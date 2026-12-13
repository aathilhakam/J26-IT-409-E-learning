"""Frozen final selections and one held-out evaluation; no training or tuning."""
from __future__ import annotations

import csv
import json
import time
import platform
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import torch
from sklearn.metrics import (mean_absolute_error, mean_squared_error, r2_score,
                             f1_score, cohen_kappa_score, confusion_matrix)
from torch.utils.data import DataLoader

from image_data import ACTIVITY_FACTORS, PROJECT_ROOT, SmartPlayImageDataset
from train_baselines import digest, extract_features, metrics
from train_vision_models import (ResNetRegressor, EfficientNetRegressor,
                                MobileNetRegressor, seed_all, save_mobile_report)

ROOT = PROJECT_ROOT / 'ai-service'
REPORT = ROOT / 'results/final_test_results.json'
ARCHES = ('resnet18', 'efficientnet_b0', 'mobilenet_v3_large')
CLASSES = dict(zip(ARCHES, (ResNetRegressor, EfficientNetRegressor, MobileNetRegressor)))
COUNTS = dict(zip(ACTIVITY_FACTORS, (28, 14, 18)))
SELECTIONS = {'creative_coloring': ['mobilenet_v3_large'],
              'creative_drawing': ['efficientnet_b0'],
              'picture_completion': ['resnet18', 'mobilenet_v3_large']}


def read_csv(path):
    with path.open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def evaluate(y, p, factors):
    result = metrics(y, p, factors)
    q = np.clip(np.rint(p), 1, 4).astype(int)
    for i, f in enumerate(factors):
        target, pred, rounded = y[:, i], p[:, i], q[:, i]
        err = np.abs(pred-target)
        kappa = cohen_kappa_score(target, rounded, labels=[1,2,3,4], weights='quadratic')
        result['per_factor'][f].update({
            'exact_rounded_agreement': float(np.mean(rounded == target)),
            'within_0_5': float(np.mean(err <= .5)), 'within_1_0': float(np.mean(err <= 1)),
            'macro_f1': float(f1_score(target, rounded, labels=[1,2,3,4], average='macro', zero_division=0)),
            'qwk': float(kappa) if np.isfinite(kappa) else None,
            'confusion_matrix': confusion_matrix(target, rounded, labels=[1,2,3,4]).tolist(),
            'target_support': [int(np.sum(target == s)) for s in (1,2,3,4)],
            'rounded_prediction_counts': [int(np.sum(rounded == s)) for s in (1,2,3,4)],
            'target_mean': float(target.mean()), 'target_std': float(target.std()),
            'prediction_mean': float(pred.mean()), 'prediction_std': float(pred.std()),
            'prediction_min': float(pred.min()), 'prediction_max': float(pred.max()),
        })
    rows = list(result['per_factor'].values())
    for key in ('exact_rounded_agreement','within_0_5','within_1_0','macro_f1','qwk'):
        defined = [r[key] for r in rows if r[key] is not None]
        result['overall'][key] = float(np.mean(defined)) if defined else None
    return result


def restore(activity, arch, device):
    checkpoint = torch.load(ROOT/'models'/f'{activity}_{arch}.pt', map_location='cpu', weights_only=True)
    assert checkpoint['seed'] == 42
    assert checkpoint['factor_order'] == list(ACTIVITY_FACTORS[activity])
    model = CLASSES[arch](checkpoint['recipe'])
    model.load_state_dict(checkpoint['model_state'], strict=True)
    return model.to(device).eval()


@torch.inference_mode()
def forward(models, x, device):
    # Preserve each checkpoint's inference clipping before equal-weight averaging.
    with torch.autocast('cuda', dtype=torch.float16, enabled=device.type == 'cuda'):
        return torch.stack([m(x).float().clamp(1,4) for m in models]).mean(0)


def benchmark(activity, ds):
    result = {'batch_size': 1, 'warmup_runs': 10, 'timed_runs': 50,
              'checkpoint_bytes': {a:(ROOT/'models'/f'{activity}_{a}.pt').stat().st_size for a in SELECTIONS[activity]},
              'loading_requirements': 'Python/PyTorch/torchvision plus train_vision_models and image_data; strict state_dict load; no pretrained downloads needed; ensemble loads both checkpoints'}
    for name in ('cpu','cuda') if torch.cuda.is_available() else ('cpu',):
        device = torch.device(name)
        start = time.perf_counter()
        models = [restore(activity,a,device) for a in SELECTIONS[activity]]
        if name == 'cuda': torch.cuda.synchronize()
        result[name+'_load_seconds'] = time.perf_counter()-start
        x = ds[0]['image'].unsqueeze(0).to(device)
        for _ in range(10): forward(models,x,device)
        times=[]
        for _ in range(50):
            if name == 'cuda': torch.cuda.synchronize()
            start=time.perf_counter(); forward(models,x,device)
            if name == 'cuda': torch.cuda.synchronize()
            times.append((time.perf_counter()-start)*1000)
        result[name+'_model_only_ms']={'median':float(np.median(times)), 'mean':float(np.mean(times)), 'p95':float(np.percentile(times,95))}
        full=[]
        for i in range(len(ds)):
            if name=='cuda': torch.cuda.synchronize()
            start=time.perf_counter()
            tensor=ds[i]['image'].unsqueeze(0).to(device)
            forward(models,tensor,device)
            if name=='cuda': torch.cuda.synchronize()
            full.append((time.perf_counter()-start)*1000)
        result[name+'_image_to_scores_ms']={'median':float(np.median(full)), 'mean':float(np.mean(full)), 'p95':float(np.percentile(full,95))}
        del models,x
        if name=='cuda': torch.cuda.empty_cache()
    result['timing_scope']='Model-only excludes file decoding, preprocessing and transfers. Image-to-scores includes disk read, EXIF/RGB/padding/normalization, tensor transfer and inference; excludes UI, network and comment generation. CPU float32, GPU float16 autocast; 2 CPU threads; hot file cache and no service concurrency.'
    return result


def main():
    if REPORT.exists(): raise FileExistsError('Final report already exists; refusing to rerun or overwrite')
    torch.set_num_threads(2); seed_all(42)
    torch.backends.cudnn.benchmark=False; torch.backends.cudnn.deterministic=True
    torch.use_deterministic_algorithms(True)
    # This manifest is persisted BEFORE any test labels or predictions are opened.
    protected = list((ROOT/'models').glob('*.pt'))+list((ROOT/'models').glob('*.joblib'))
    protected += [p for p in (ROOT/'results').glob('*.json')]
    before = {str(p.relative_to(PROJECT_ROOT)): digest(p) for p in protected}
    manifest = {'frozen_at_utc':datetime.now(timezone.utc).isoformat(), 'seed':42,
                'selection_fixed_before_test_access':True, 'selections':SELECTIONS,
                'ensemble_weights':{'picture_completion':[.5,.5]},
                'checkpoint_sha256': {k:v for k,v in before.items() if '/models/' in k.replace('\\','/')},
                'rationale':{'creative_coloring':'MobileNet regression selected for validation RMSE/R2 and ordinal agreement/F1/kappa, despite higher MAE than EfficientNet.',
                  'creative_drawing':'EfficientNet regression selected for validation MAE and ordinal metrics; retained despite overfitting risk.',
                  'picture_completion':'Fixed ResNet/MobileNet equal-weight ensemble selected for validation MAE and ordinal agreement. No test-driven reselection.'}}
    report={'manifest':manifest,'status':'selection_frozen_before_test_access','activities':{},
            'versions':{'python':platform.python_version(),'torch':str(torch.__version__)},
            'metric_definitions':'Continuous MAE; pooled RMSE; mean of defined factor R2; clipped np.rint scores (ties-to-even); fixed-four-label macro F1 zero_division=0; quadratic kappa on [1,2,3,4]; overall F1/kappa average defined factor values; population distribution SD.'}
    save_mobile_report(REPORT,report)
    print('Final selections and fingerprints persisted before test access',flush=True)
    baseline=json.loads((ROOT/'results/baseline_validation_results.json').read_text())
    # Match historical image hashes, including test files, from original audit inventory.
    inventory=read_csv(ROOT/'results/dataset_inventory.csv')
    hash_records={}
    for row in inventory:
        for key in ('image_path','relative_path','file_path','path','file'):
            if row.get(key):
                for sha_key in ('sha256','sha256_hash','sha_256'):
                    if row.get(sha_key): hash_records[row[key].replace('\\','/')]=row[sha_key]
    all_rows={}; students={s:set() for s in ('train','val','test')}
    for activity in ACTIVITY_FACTORS:
        for split in students:
            rows=read_csv(ROOT/'data/splits'/activity/f'{split}.csv')
            all_rows[activity,split]=rows
            students[split].update(r['student_id'] for r in rows)
    assert not (students['test']&students['train'] or students['test']&students['val'] or students['train']&students['val'])
    report['student_integrity']={'counts':{s:len(v) for s,v in students.items()},'pairwise_overlap':0,'global_across_activities':True}
    source_before={}
    device=torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    for activity,factors in ACTIVITY_FACTORS.items():
        ds=SmartPlayImageDataset(ROOT/'data/splits'/activity/'test.csv',activity)
        assert len(ds)==COUNTS[activity]
        rows=ds.rows; labels=np.array([[int(r[f]) for f in factors] for r in rows],float)
        bundle=joblib.load(ROOT/'models'/f'{activity}_baselines.joblib')
        assert tuple(bundle['factors'])==factors and bundle['seed']==42
        paths={str(ds.split_csv.relative_to(PROJECT_ROOT)):digest(ds.split_csv)}
        matches=0
        for row in rows:
            path=row['image_path']; sha=digest(PROJECT_ROOT/path); paths[path]=sha
            expected=hash_records.get(path.replace('\\','/'))
            if expected is None:
                candidates=[v for k,v in hash_records.items() if k.endswith('/'+Path(path).name)]
                if len(candidates)==1: expected=candidates[0]
            if expected is not None:
                assert sha==expected, path
                matches+=1
        if matches != len(ds):
            raise RuntimeError('Historical test image fingerprints are incomplete')
        source_before.update(paths)
        features=[]
        for row in rows:
            vector,schema=extract_features(PROJECT_ROOT/row['image_path'])
            assert schema==bundle['feature_names']; features.append(vector)
        predictions={'mean_predictor':np.tile(bundle['mean_scores'],(len(ds),1)),
                     'random_forest':np.clip(bundle['random_forest'].predict(np.stack(features)),1,4)}
        for arch in ARCHES:
            ds.preprocess=__import__('image_data').ArtworkPreprocessor(arch)
            model=restore(activity,arch,device)
            with torch.inference_mode():
                predictions[arch]=np.concatenate([forward([model],b['image'].to(device),device).cpu().numpy() for b in DataLoader(ds,batch_size=8,num_workers=0)]).astype(float)
            del model
        if activity=='picture_completion': predictions['frozen_ensemble']=(predictions['resnet18']+predictions['mobilenet_v3_large'])/2
        item={'samples':len(ds),'factor_order':list(factors),'image_ids':[r['image_id'] for r in rows],
              'targets':labels.tolist(),'historical_image_hash_matches':matches,'historical_inventory_columns':list(inventory[0]),'source_sha256':paths,'methods':{}}
        for name,pred in predictions.items():
            assert pred.shape==labels.shape and np.isfinite(pred).all() and ((pred>=1)&(pred<=4)).all()
            result=evaluate(labels,pred,factors)
            for i,f in enumerate(factors):
                result['per_factor'][f]['mae_improvement_vs_mean']=float(np.mean(abs(predictions['mean_predictor'][:,i]-labels[:,i]))-result['per_factor'][f]['mae'])
                result['per_factor'][f]['mae_improvement_vs_rf']=float(np.mean(abs(predictions['random_forest'][:,i]-labels[:,i]))-result['per_factor'][f]['mae'])
            result['overall']['mae_improvement_vs_mean']=float(np.mean(abs(predictions['mean_predictor']-labels))-result['overall']['mae'])
            result['overall']['mae_improvement_vs_rf']=float(np.mean(abs(predictions['random_forest']-labels))-result['overall']['mae'])
            item['methods'][name]={'predictions':pred.tolist(),'metrics':result}
        item['deployment']=benchmark(activity,ds)
        item['integrity_note']='Image hashes verified against original audit inventory. Test CSV fingerprint captured for this evaluation; no historical test-CSV hash was available in prior training reports.'
        previous={a:json.loads((ROOT/'results'/f'{a}_validation_results.json').read_text())['activities'][activity]
                  for a in ARCHES}
        vp={a:np.array(v['selected']['validation_predictions'] if a=='mobilenet_v3_large'
                       else v['primary']['validation_predictions']) for a,v in previous.items()}
        selected='frozen_ensemble' if activity=='picture_completion' else SELECTIONS[activity][0]
        val_predictions=(vp['resnet18']+vp['mobilenet_v3_large'])/2 if selected=='frozen_ensemble' else vp[selected]
        vm=evaluate(np.array(previous['resnet18']['validation_targets']),val_predictions,factors)
        item['frozen_selection_validation_metrics']=vm
        item['test_minus_validation']={k:result-vm['overall'][k] for k,result in item['methods'][selected]['metrics']['overall'].items()
                                       if k in vm['overall'] and result is not None and vm['overall'][k] is not None}
        report['activities'][activity]=item;save_mobile_report(REPORT,report)
        print(activity,{k:round(v['metrics']['overall']['mae'],4) for k,v in item['methods'].items()},flush=True)
    # Independent sklearn calculation from the persisted predictions (not in-memory outputs).
    saved=json.loads(REPORT.read_text())
    for item in saved['activities'].values():
        y=np.array(item['targets'])
        for method in item['methods'].values():
            p=np.array(method['predictions']); o=method['metrics']['overall']
            np.testing.assert_allclose([o['mae'],o['rmse']], [mean_absolute_error(y,p),np.sqrt(mean_squared_error(y,p))],atol=1e-12)
            r2s=[]
            for i,f in enumerate(item['factor_order']):
                z=method['metrics']['per_factor'][f]; yi=y[:,i]; pi=p[:,i]; q=np.clip(np.rint(pi),1,4)
                if np.var(yi)>0: r2s.append(r2_score(yi,pi))
                np.testing.assert_allclose([z['mae'],z['rmse'],z['macro_f1']], [mean_absolute_error(yi,pi),np.sqrt(mean_squared_error(yi,pi)),f1_score(yi,q,labels=[1,2,3,4],average='macro',zero_division=0)],atol=1e-12)
                assert np.array_equal(z['confusion_matrix'],confusion_matrix(yi,q,labels=[1,2,3,4]))
            if r2s: np.testing.assert_allclose(o['r2'],np.mean(r2s),atol=1e-12)
    assert all(digest(PROJECT_ROOT/k)==v for k,v in before.items())
    assert all(digest(PROJECT_ROOT/k)==v for k,v in source_before.items())
    report.update(status='completed',saved_prediction_metrics_independently_verified=True,prior_artifacts_unchanged=True,
                  limitations=['Test evaluation is held out from these recorded training/validation runs; historical human-only sample independence and teacher-validation provenance were not independently established.',
                  'Only 60 test images and sparse score levels; missing-class F1 is set to zero and cannot demonstrate performance for absent levels.',
                  'Extensive repeated validation selection creates selection bias; final selections were fixed before this test access.',
                  'Pretrained ImageNet features and labels may encode dataset/camera/annotation biases; no claim of independent teacher-assessment validity.',
                  'Latency is local warm-cache timing, not production service latency.'])
    save_mobile_report(REPORT,report)
    print('Final report verified',flush=True)


if __name__=='__main__': main()
