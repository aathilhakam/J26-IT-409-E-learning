package lk.smartplay.adaptive.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.web.server.ResponseStatusException;

import lk.smartplay.adaptive.dto.ConfirmExamSubmissionRequest;
import lk.smartplay.adaptive.model.ExamSubmission;
import lk.smartplay.adaptive.model.Examination;
import lk.smartplay.adaptive.model.LearningRecord;
import lk.smartplay.adaptive.model.Student;
import lk.smartplay.adaptive.repository.ExamSubmissionRepository;
import lk.smartplay.adaptive.repository.ExaminationRepository;
import lk.smartplay.adaptive.repository.LearningRecordRepository;
import lk.smartplay.adaptive.repository.StudentRepository;

@ExtendWith(MockitoExtension.class)
class ExamSubmissionServiceTest {

    private static final String OWNER_ID = "teacher-1";
    private static final String EXAM_ID = "exam-1";
    private static final String SUBMISSION_ID = "submission-1";

    @Mock private ExamSubmissionRepository submissionRepository;
    @Mock private ExaminationRepository examinationRepository;
    @Mock private StudentRepository studentRepository;
    @Mock private LearningRecordRepository learningRecordRepository;

    private ExamSubmissionService service;
    private Examination examination;
    private ExamSubmission submission;

    @BeforeEach
    void setUp() {
        service = new ExamSubmissionService(
                submissionRepository,
                examinationRepository,
                studentRepository,
                learningRecordRepository,
                "target/test-exam-submissions");
        examination = new Examination(OWNER_ID, "Number Check", "Numeracy", List.of(
                new Examination.Question(1, "A", 2.0),
                new Examination.Question(2, "B", 1.0)));
        submission = new ExamSubmission(
                EXAM_ID, "sheet.png", "stored.png", "image/png", 100, OWNER_ID);

        when(examinationRepository.findByIdAndOwnerId(EXAM_ID, OWNER_ID))
                .thenReturn(Optional.of(examination));
        when(submissionRepository.findByIdAndExaminationIdAndOwnerId(
                SUBMISSION_ID, EXAM_ID, OWNER_ID))
                .thenReturn(Optional.of(submission));
    }

    @Test
    void confirmsReviewedAnswersAndCreatesLearningRecord() {
        Student student = new Student("Amaya", "SP-001", "Grade 1", OWNER_ID);
        when(studentRepository.findByOwnerIdAndIndexNumber(OWNER_ID, "SP-001"))
                .thenReturn(Optional.of(student));
        when(submissionRepository.save(any(ExamSubmission.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        ExamSubmission result = service.confirm(
                EXAM_ID,
                SUBMISSION_ID,
                new ConfirmExamSubmissionRequest("sp-001", Map.of(1, "a", 2, "C")),
                OWNER_ID);

        assertSame(submission, result);
        assertEquals("CONFIRMED", result.getStatus());
        assertEquals("SP-001", result.getStudentIndexNumber());
        assertEquals(Map.of(1, "A", 2, "C"), result.getFinalAnswers());
        assertEquals(1, result.getCorrectCount());
        assertEquals(1, result.getIncorrectCount());
        assertEquals(0, result.getUnansweredCount());
        assertEquals(2.0, result.getScore());
        assertEquals(3.0, result.getMaxScore());
        assertEquals(66.7, result.getPercentage());
        verify(learningRecordRepository).insert(any(LearningRecord.class));
    }

    @Test
    void rejectsAnswersOutsideTheSupportedChoices() {
        ResponseStatusException error = assertThrows(
                ResponseStatusException.class,
                () -> service.confirm(
                        EXAM_ID,
                        SUBMISSION_ID,
                        new ConfirmExamSubmissionRequest("SP-001", Map.of(1, "E")),
                        OWNER_ID));

        assertEquals(400, error.getStatusCode().value());
        verify(studentRepository, never()).findByOwnerIdAndIndexNumber(any(), any());
        verify(learningRecordRepository, never()).insert(any(LearningRecord.class));
    }

    @Test
    void rejectsAnIndexNumberThatDoesNotBelongToTheTeacher() {
        when(studentRepository.findByOwnerIdAndIndexNumber(OWNER_ID, "SP-999"))
                .thenReturn(Optional.empty());

        ResponseStatusException error = assertThrows(
                ResponseStatusException.class,
                () -> service.confirm(
                        EXAM_ID,
                        SUBMISSION_ID,
                        new ConfirmExamSubmissionRequest("SP-999", Map.of(1, "A")),
                        OWNER_ID));

        assertEquals(404, error.getStatusCode().value());
        verify(learningRecordRepository, never()).insert(any(LearningRecord.class));
    }

    @Test
    void repeatedMatchingConfirmationReturnsExistingResultWithoutDuplicateRecord() {
        submission.confirm("student-1", "SP-001", Map.of(1, "A", 2, "B"), 2, 0, 0, 3.0, 3.0);
        submission.markConfirmed();

        ExamSubmission result = service.confirm(
                EXAM_ID,
                SUBMISSION_ID,
                new ConfirmExamSubmissionRequest("sp-001", Map.of(1, "a", 2, "b")),
                OWNER_ID);

        assertSame(submission, result);
        assertEquals("CONFIRMED", result.getStatus());
        verify(studentRepository, never()).findByOwnerIdAndIndexNumber(any(), any());
        verify(learningRecordRepository, never()).insert(any(LearningRecord.class));
    }
}
