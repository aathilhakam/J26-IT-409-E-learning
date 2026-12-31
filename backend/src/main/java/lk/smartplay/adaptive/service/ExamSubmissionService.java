package lk.smartplay.adaptive.service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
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

@Service
public class ExamSubmissionService {

    private static final long MAX_FILE_SIZE =
            20L * 1024 * 1024;

    private static final int MAX_BULK_FILES = 50;

    private static final Set<String> IMAGE_TYPES =
            Set.of("jpg", "jpeg", "png", "pdf");

    private final ExamSubmissionRepository submissionRepository;
    private final ExaminationRepository examinationRepository;
    private final StudentRepository studentRepository;
    private final LearningRecordRepository learningRecordRepository;
    private final Path storageDirectory;

    public ExamSubmissionService(
            ExamSubmissionRepository submissionRepository,
            ExaminationRepository examinationRepository,
            StudentRepository studentRepository,
            LearningRecordRepository learningRecordRepository,
            @Value("${smartplay.exam.storage-dir:./data/exam-submissions}")
            String storageDirectory) {

        this.submissionRepository = submissionRepository;
        this.examinationRepository = examinationRepository;
        this.studentRepository = studentRepository;
        this.learningRecordRepository = learningRecordRepository;

        this.storageDirectory = Path.of(storageDirectory)
                .toAbsolutePath()
                .normalize();
    }

    // Upload examination paper images
    public List<ExamSubmission> upload(
            String examinationId,
            String ownerId,
            List<MultipartFile> files) {

        findExamination(examinationId, ownerId);

        if (files == null ||
                files.isEmpty() ||
                files.size() > MAX_BULK_FILES) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Upload between 1 and 50 answer-sheet images at a time");
        }

        List<ExamSubmission> saved = new ArrayList<>();

        for (MultipartFile file : files) {

            saved.add(
                    storeOne(examinationId, ownerId, file));
        }

        return saved;
    }

    // List examination submissions
    public List<ExamSubmission> findAll(
            String examinationId,
            String ownerId) {

        findExamination(examinationId, ownerId);

        return submissionRepository
                .findByExaminationIdAndOwnerIdOrderByUploadedAtDesc(
                        examinationId, ownerId);
    }

    // Confirm reviewed examination answers
    public ExamSubmission confirm(
            String examinationId,
            String submissionId,
            ConfirmExamSubmissionRequest request,
            String ownerId) {

        Examination examination =
                findExamination(examinationId, ownerId);

        ExamSubmission submission = submissionRepository
                .findByIdAndExaminationIdAndOwnerId(
                        submissionId,
                        examinationId,
                        ownerId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "Submission not found"));

        if (request == null ||
                request.studentIndexNumber() == null ||
                request.studentIndexNumber().isBlank() ||
                request.answers() == null) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Student index and answers are required");
        }

        String indexNumber = request.studentIndexNumber()
                .trim()
                .toUpperCase(Locale.ROOT);

        // Confirm the scanned index belongs to this teacher before calculating or saving marks.
        Student student = studentRepository
                .findByOwnerIdAndIndexNumber(ownerId, indexNumber)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "No student was found with index number " + indexNumber));

        Map<Integer, String> reviewedAnswers =
                new LinkedHashMap<>();

        int correct = 0;
        int incorrect = 0;
        int unanswered = 0;

        double score = 0;
        double maxScore = 0;

        // Calculate marks using the examination answer key
        for (Examination.Question question :
                examination.getQuestions()) {

            int number = question.getQuestionNumber();

            String supplied = request.answers().get(number);

            String answer = supplied == null
                    ? ""
                    : supplied.trim()
                            .toUpperCase(Locale.ROOT);

            if (!answer.isEmpty() &&
                    !Set.of("A", "B", "C", "D").contains(answer)) {

                throw new ResponseStatusException(
                        HttpStatus.BAD_REQUEST,
                        "Answer for question " + number
                                + " must be A, B, C, D or blank");
            }

            reviewedAnswers.put(number, answer);

            maxScore += question.getMarks();

            if (answer.isEmpty()) {

                unanswered++;

            } else if (answer.equals(
                    question.getCorrectOption())) {

                correct++;
                score += question.getMarks();

            } else {

                incorrect++;
            }
        }

        // Reject unknown question numbers
        if (!reviewedAnswers.keySet()
                .containsAll(request.answers().keySet())) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Unknown question number");
        }

        // Validate calculated marks
        if (!Double.isFinite(score) ||
                !Double.isFinite(maxScore) ||
                maxScore <= 0) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Invalid examination marks");
        }

        // Handle repeated or interrupted confirmations
        if ("CONFIRMED".equals(submission.getStatus()) ||
                "CONFIRMING".equals(submission.getStatus())) {

            if (!indexNumber.equals(
                    submission.getStudentIndexNumber()) ||
                    !reviewedAnswers.equals(
                            submission.getFinalAnswers())) {

                throw new ResponseStatusException(
                        HttpStatus.CONFLICT,
                        "The original confirmation cannot be changed");
            }

            if ("CONFIRMED".equals(submission.getStatus())) {

                return submission;
            }

            return finishConfirmation(
                    examination, submission);
        }

        if (!"AWAITING_REVIEW".equals(submission.getStatus())) {

            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Submission cannot be confirmed in its current status");
        }

        // Prepare the submission before saving the learning record
        submission.confirm(
                student.getId(),
                indexNumber,
                reviewedAnswers,
                correct,
                incorrect,
                unanswered,
                score,
                maxScore
        );

        try {

            submission = submissionRepository.save(submission);

        } catch (OptimisticLockingFailureException ex) {

            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Submission was updated. Refresh and retry.",
                    ex);
        }

        return finishConfirmation(
                examination, submission);
    }

    // Save the learning record and finalize the submission
    private ExamSubmission finishConfirmation(
            Examination examination,
            ExamSubmission submission) {

        LearningRecord record =
                LearningRecord.forExamSubmission(
                        submission.getId(),
                        submission.getStudentId(),
                        examination.getSubject(),
                        submission.getScore(),
                        submission.getMaxScore(),
                        "Confirmed examination: "
                                + examination.getTitle()
                                + ". Correct: "
                                + submission.getCorrectCount()
                                + ", incorrect: "
                                + submission.getIncorrectCount()
                                + ", unanswered: "
                                + submission.getUnansweredCount()
                                + ". Submission ID: "
                                + submission.getId(),
                        submission.getConfirmedAt()
                );

        try {

            learningRecordRepository.insert(record);

        } catch (DuplicateKeyException ex) {

            LearningRecord existing = learningRecordRepository
                    .findById(record.getId())
                    .orElseThrow(() -> ex);

            if (!Objects.equals(
                    existing.getStudentId(),
                    record.getStudentId()) ||
                    !Objects.equals(
                            existing.getDomain(),
                            record.getDomain()) ||
                    Double.compare(
                            existing.getScore(),
                            record.getScore()) != 0 ||
                    Double.compare(
                            existing.getMaxScore(),
                            record.getMaxScore()) != 0) {

                throw new ResponseStatusException(
                        HttpStatus.CONFLICT,
                        "Existing learning record does not match submission",
                        ex);
            }
        }

        // Mark as confirmed only after the learning record exists
        submission.markConfirmed();

        try {

            return submissionRepository.save(submission);

        } catch (OptimisticLockingFailureException ex) {

            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Submission was updated. Refresh and retry.",
                    ex);
        }
    }

    // Retrieve original answer-sheet image
    public Path fileFor(
            String examinationId,
            String submissionId,
            String ownerId) {

        ExamSubmission submission = submissionRepository
                .findByIdAndExaminationIdAndOwnerId(
                        submissionId,
                        examinationId,
                        ownerId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "Submission not found"));

        Path file = resolve(
                submission.getStorageFileName());

        if (!Files.isRegularFile(file)) {

            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Original answer sheet not found");
        }

        return file;
    }

    public void deleteSubmission(
            String examinationId,
            String submissionId,
            String ownerId) {

        ExamSubmission submission = submissionRepository
                .findByIdAndExaminationIdAndOwnerId(
                        submissionId, examinationId, ownerId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND, "Submission not found"));

        Path file = resolve(submission.getStorageFileName());
        try {
            Files.deleteIfExists(file);
        } catch (IOException ex) {
            throw new ResponseStatusException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "Could not delete the stored student paper", ex);
        }

        // Confirmed papers also create a learning record. Remove that mark record with its paper.
        learningRecordRepository.deleteById("exam-" + submissionId);
        submissionRepository.delete(submission);
    }

    // Store an individual examination image
    private ExamSubmission storeOne(
            String examinationId,
            String ownerId,
            MultipartFile file) {

        if (file == null || file.isEmpty()) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "An uploaded answer sheet is empty");
        }

        if (file.getSize() > MAX_FILE_SIZE) {

            throw new ResponseStatusException(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "Each answer sheet must be 20 MB or smaller");
        }

        String originalName =
                safeName(file.getOriginalFilename());

        String extension = extension(originalName);

        if (!IMAGE_TYPES.contains(extension)) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Upload a JPG, PNG or PDF answer paper");
        }

        byte[] header;

        try (InputStream input = file.getInputStream()) {

            header = input.readNBytes(8);

        } catch (IOException ex) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Could not read answer-sheet image",
                    ex);
        }

        if (!validImageSignature(extension, header)) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "The uploaded file is not a valid JPG or PNG image");
        }

        String contentType = extension.equals("png")
                ? "image/png"
                : extension.equals("pdf") ? "application/pdf" : "image/jpeg";

        String storedName =
                UUID.randomUUID() + "." + extension;

        Path target = resolve(storedName);

        try {

            Files.createDirectories(storageDirectory);

            try (InputStream input = file.getInputStream()) {

                Files.copy(input, target);
            }

        } catch (IOException ex) {

            throw new ResponseStatusException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "Could not store answer sheet",
                    ex);
        }

        try {

            return submissionRepository.save(
                    new ExamSubmission(
                            examinationId,
                            originalName,
                            storedName,
                            contentType,
                            file.getSize(),
                            ownerId));

        } catch (RuntimeException ex) {

            try {

                Files.deleteIfExists(target);

            } catch (IOException cleanup) {

                ex.addSuppressed(cleanup);
            }

            throw ex;
        }
    }

    // Validate examination ownership
    private Examination findExamination(
            String id,
            String ownerId) {

        return examinationRepository
                .findByIdAndOwnerId(id, ownerId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "Examination not found"));
    }

    // Prevent access outside the image storage directory
    private Path resolve(String name) {

        Path path = storageDirectory
                .resolve(name)
                .normalize();

        if (!path.startsWith(storageDirectory)) {

            throw new ResponseStatusException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "Invalid answer-sheet path");
        }

        return path;
    }

    // Validate and sanitize uploaded file names
    private static String safeName(String supplied) {

        if (supplied == null || supplied.isBlank()) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Uploaded image must have a file name");
        }

        String name = supplied.replace('\\', '/');

        name = name.substring(name.lastIndexOf('/') + 1)
                .replaceAll("[\\p{Cntrl}]", "")
                .trim();

        if (name.isEmpty() || name.length() > 180) {

            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Image file name must be 1 to 180 characters");
        }

        return name;
    }

    // Extract file extension
    private static String extension(String name) {

        int dot = name.lastIndexOf('.');

        return dot < 0
                ? ""
                : name.substring(dot + 1)
                        .toLowerCase(Locale.ROOT);
    }

    // Validate JPG, PNG and PDF file signatures
    private static boolean validImageSignature(
            String extension,
            byte[] bytes) {

        if (extension.equals("png")) {

            byte[] signature = new byte[] {
                    (byte) 0x89,
                    0x50,
                    0x4e,
                    0x47,
                    0x0d,
                    0x0a,
                    0x1a,
                    0x0a
            };

            if (bytes.length < signature.length) {
                return false;
            }

            for (int i = 0; i < signature.length; i++) {

                if (bytes[i] != signature[i]) {
                    return false;
                }
            }

            return true;
        }

        if (extension.equals("pdf")) {
            return bytes.length >= 5
                    && bytes[0] == '%'
                    && bytes[1] == 'P'
                    && bytes[2] == 'D'
                    && bytes[3] == 'F'
                    && bytes[4] == '-';
        }

        return bytes.length >= 3
                && (bytes[0] & 0xff) == 0xff
                && (bytes[1] & 0xff) == 0xd8
                && (bytes[2] & 0xff) == 0xff;
    }
}
