package lk.smartplay.adaptive.service;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.springframework.stereotype.Service;

import lk.smartplay.adaptive.dto.ConfirmExamSubmissionRequest;
import lk.smartplay.adaptive.model.ExamSubmission;
import lk.smartplay.adaptive.repository.ExamSubmissionRepository;
import org.springframework.web.multipart.MultipartFile;

@Service
public class ExamAutoMarkingService {
    private final ExamSubmissionService submissions;
    private final ExamSubmissionRepository repository;
    private final OmrClient omr;

    public ExamAutoMarkingService(ExamSubmissionService submissions, ExamSubmissionRepository repository, OmrClient omr) {
        this.submissions = submissions;
        this.repository = repository;
        this.omr = omr;
    }

    public List<ExamSubmission> uploadAndMark(String examId, String ownerId, List<MultipartFile> files) {
        List<ExamSubmission> uploaded = submissions.upload(examId, ownerId, files);
        List<ExamSubmission> results = new ArrayList<>();
        for (ExamSubmission submission : uploaded) {
            try {
                Path path = submissions.fileFor(examId, submission.getId(), ownerId);
                OmrClient.ScanResult scan = omr.scanStudent(path);
                ConfirmExamSubmissionRequest request = new ConfirmExamSubmissionRequest(
                        scan.studentIndexNumber(),
                        java.util.stream.IntStream.range(0, scan.answers().size())
                                .boxed().collect(java.util.stream.Collectors.toMap(i -> i + 1, scan.answers()::get)));
                results.add(submissions.confirm(examId, submission.getId(), request, ownerId));
            } catch (RuntimeException ex) {
                submission.setRecognitionError(ex.getMessage());
                results.add(repository.save(submission));
            }
        }
        return results;
    }
}
