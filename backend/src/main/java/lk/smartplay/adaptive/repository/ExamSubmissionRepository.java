package lk.smartplay.adaptive.repository;

import java.util.List;
import java.util.Optional;

import org.springframework.data.mongodb.repository.MongoRepository;

import lk.smartplay.adaptive.model.ExamSubmission;

public interface ExamSubmissionRepository extends MongoRepository<ExamSubmission, String> {
    List<ExamSubmission> findByExaminationIdAndOwnerIdOrderByUploadedAtDesc(
            String examinationId, String ownerId);

    Optional<ExamSubmission> findByIdAndExaminationIdAndOwnerId(
            String id, String examinationId, String ownerId);
}
