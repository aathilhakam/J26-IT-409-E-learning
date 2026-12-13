"""In-memory, non-sensitive fixtures only; no student or held-out samples."""
import io
import json
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import numpy as np
import torch
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'))
import image_creativity_api as api
from evaluate_final_models import restore, forward


def fixture(fmt='PNG', transparent=False):
    image=Image.new('RGBA' if transparent else 'RGB',(320,240),(255,255,255,0) if transparent else 'white')
    draw=ImageDraw.Draw(image)
    draw.ellipse((90,40,230,180),fill='yellow',outline='red',width=5)
    draw.rectangle((35,185,285,210),fill='blue')
    raw=io.BytesIO(); image.save(raw,format=fmt);return raw.getvalue()


class ImageApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app=api.create_app(device='cpu'); cls.client=TestClient(cls.app);cls.client.__enter__()
        cls.hashes={p:api.digest(p) for p in (api.ROOT/'models').glob('*.pt')}
    @classmethod
    def tearDownClass(cls):
        assert all(api.digest(p)==v for p,v in cls.hashes.items())
        cls.client.__exit__(None,None,None)

    def post(self,a='creative_coloring',raw=None,fmt='PNG',**data):
        return self.client.post('/predict/image',data={'activity_type':a,**data},files={'file':('fixture',raw if raw is not None else fixture(fmt),'image/png' if fmt=='PNG' else 'image/jpeg')})

    def test_all_routes_and_evaluation_consistency(self):
        for activity,arches in api.SELECTED.items():
            response=self.post(activity,activity_id='development-fixture',session_id='development-session')
            self.assertEqual(response.status_code,200,response.text);body=response.json()
            self.assertEqual([f['factor_id'] for f in body['factor_scores']],list(api.ACTIVITY_FACTORS[activity]))
            self.assertEqual(body['teacher_review_status'],'pending');self.assertEqual(body['model_version'],'1')
            self.assertEqual(body['model_id'],api.MODEL_IDS[activity])
            self.assertTrue(all(1<=f['continuous_score']<=4 for f in body['factor_scores']))
            x=api.ArtworkPreprocessor(arches[0])(Image.open(io.BytesIO(fixture()))).unsqueeze(0)
            models=[restore(activity,a,torch.device('cpu')) for a in arches]
            expected=forward(models,x,torch.device('cpu'))[0].numpy()
            np.testing.assert_allclose(expected,[f['continuous_score'] for f in body['factor_scores']],atol=1e-6,rtol=0)
            if len(models)==2:
                with torch.inference_mode():
                    manual=(models[0](x).float().clamp(1,4)+models[1](x).float().clamp(1,4))/2
                np.testing.assert_allclose(expected,manual[0].numpy(),atol=1e-6)
            print('ACTUAL_CPU_RESPONSE',json.dumps(body),flush=True)

    def test_health(self):
        r=self.client.get('/health');self.assertEqual(r.status_code,200);self.assertTrue(all(r.json()['model_readiness'].values()))

    def test_concurrent_requests(self):
        original=[id(m) for models in self.app.state.registry.models.values() for m in models]
        with ThreadPoolExecutor(max_workers=4) as pool:
            results=list(pool.map(lambda _: self.post(),range(4)))
        self.assertTrue(all(r.status_code==200 for r in results))
        scores=[[f['continuous_score'] for f in r.json()['factor_scores']] for r in results]
        np.testing.assert_array_equal(scores,np.tile(scores[0],(4,1)))
        self.assertEqual(original,[id(m) for models in self.app.state.registry.models.values() for m in models])

    def test_formats_transparency_and_exif(self):
        self.assertEqual(self.post(fmt='JPEG').status_code,200)
        r=self.post(raw=fixture(transparent=True));self.assertEqual(r.status_code,200)
        self.assertTrue(any('Alpha' in s for s in r.json()['warnings']))
        im=Image.new('RGB',(160,100),'white');exif=im.getexif();exif[274]=6
        raw=io.BytesIO();im.save(raw,format='JPEG',exif=exif)
        self.assertEqual(self.post(raw=raw.getvalue(),fmt='JPEG').status_code,200)

    def test_invalid_inputs(self):
        for args,status in [({'a':'unknown'},422),({'raw':b'bad'},400),({'raw':b''},400)]:
            r=self.post(**args);self.assertEqual(r.status_code,status);self.assertIn('error',r.json())
        r=self.client.post('/predict/image',files={'file':('x',fixture())});self.assertEqual(r.status_code,422)
        r=self.client.post('/predict/image',data={'activity_type':'creative_coloring'});self.assertEqual(r.status_code,422)
        raw=io.BytesIO();Image.new('RGB',(10,10)).save(raw,format='GIF')
        self.assertEqual(self.post(raw=raw.getvalue()).status_code,415)
        self.assertEqual(self.post(session_id='x'*129).status_code,422)

    def test_size_limits(self):
        with patch.object(api,'MAX_FILE_BYTES',100):self.assertEqual(self.post().status_code,413)
        with patch.object(api,'MAX_BODY_BYTES',100):self.assertEqual(self.post().status_code,413)
        with patch.object(api,'MAX_PIXELS',100):self.assertEqual(self.post().status_code,413)

    def test_rounding_and_inference_failure(self):
        with patch.object(self.app.state.registry,'predict',return_value=np.array([1.5,2.5,3.5,4])):
            b=self.post().json();self.assertEqual([f['rubric_level'] for f in b['factor_scores']],[2,2,4,4])
            self.assertEqual([f['rubric_level_name'] for f in b['factor_scores']],['Developing','Developing','Strong Evidence','Strong Evidence'])
        with patch.object(self.app.state.registry,'predict',side_effect=RuntimeError('private path')):
            r=self.post();self.assertEqual(r.status_code,500);self.assertNotIn('private',r.text)

    def test_loading_failures(self):
        cases=[(patch.object(api.Path,'is_file',return_value=False),'checkpoint_missing'),
               (patch.object(api,'digest',return_value='bad'),'checkpoint_hash_mismatch'),
               (patch.object(api.torch,'load',side_effect=ValueError('private path')),'checkpoint_incompatible')]
        for context,code in cases:
            with context,TestClient(api.create_app(device='cpu')) as client:
                h=client.get('/health');self.assertEqual(h.status_code,503)
                self.assertEqual(set(h.json()['errors'].values()),{code})
                r=client.post('/predict/image',data={'activity_type':'creative_coloring'},files={'file':('x',fixture())})
                self.assertEqual(r.status_code,503);self.assertNotIn('private',r.text)
        with patch.object(api.torch.cuda,'is_available',return_value=False),TestClient(api.create_app(device='cuda')) as client:
            self.assertEqual(set(client.get('/health').json()['errors'].values()),{'cuda_unavailable'})

    def test_cuda_and_response_times(self):
        clients=[('cpu',self.client)]
        gpu=None
        if torch.cuda.is_available():
            gpu=TestClient(api.create_app(device='cuda'));gpu.__enter__();clients.append(('cuda',gpu))
        try:
            for name,client in clients:
                for activity in api.SELECTED:
                    def send():return client.post('/predict/image',data={'activity_type':activity},files={'file':('fixture.png',fixture(),'image/png')})
                    self.assertEqual(send().status_code,200)
                    elapsed=[]
                    for _ in range(5):
                        start=time.perf_counter();r=send();elapsed.append((time.perf_counter()-start)*1000);self.assertEqual(r.status_code,200)
                    print('API_MS',name,activity,'median',round(float(np.median(elapsed)),3),'max',round(max(elapsed),3),flush=True)
                    if name=='cuda':
                        body=r.json();x=api.ArtworkPreprocessor(api.SELECTED[activity][0])(Image.open(io.BytesIO(fixture()))).unsqueeze(0).cuda()
                        models=[restore(activity,a,torch.device('cuda')) for a in api.SELECTED[activity]]
                        expected=forward(models,x,torch.device('cuda'))[0].cpu().numpy()
                        np.testing.assert_allclose(expected,[f['continuous_score'] for f in body['factor_scores']],atol=1e-6,rtol=0)
        finally:
            if gpu:gpu.__exit__(None,None,None)


if __name__=='__main__':unittest.main()
