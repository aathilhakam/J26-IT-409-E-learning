package lk.smartplay.adaptive.model;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

import org.springframework.data.annotation.Id;
import org.springframework.data.annotation.Version;
import org.springframework.data.mongodb.core.mapping.Document;

import com.fasterxml.jackson.annotation.JsonIgnore;

@Document(collection = "exam_submissions")
public class ExamSubmission {

    @Id
    private String id;

    @Version
    private Long version;

    private String examinationId;
    private String studentId;
    private String studentIndexNumber;
    private String originalFileName;
    private String storageFileName;
    private String contentType;
    private long fileSize;
    private String status;
    private String recognitionError;

    private Map<Integer, String> finalAnswers =
            new LinkedHashMap<>();

    private int correctCount;
    private int incorrectCount;
    private int unansweredCount;

    private double score;
    private double maxScore;
    private double percentage;

    private Instant uploadedAt;
    private Instant confirmedAt;

    private String ownerId;

    public ExamSubmission() {
    }

    public ExamSubmission(
            String examinationId,
            String originalFileName,
            String storageFileName,
            String contentType,
            long fileSize,
            String ownerId) {

        this.examinationId = examinationId;
        this.originalFileName = originalFileName;
        this.storageFileName = storageFileName;
        this.contentType = contentType;
        this.fileSize = fileSize;
        this.ownerId = ownerId;

        this.status = "AWAITING_REVIEW";
        this.uploadedAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getExaminationId() {
        return examinationId;
    }

    public String getStudentId() {
        return studentId;
    }

    public String getStudentIndexNumber() {
        return studentIndexNumber;
    }

    public String getOriginalFileName() {
        return originalFileName;
    }

    @JsonIgnore
    public String getStorageFileName() {
        return storageFileName;
    }

    public String getContentType() {
        return contentType;
    }

    public long getFileSize() {
        return fileSize;
    }

    public String getStatus() {
        return status;
    }

    public String getRecognitionError() {
        return recognitionError;
    }

    public void setRecognitionError(String recognitionError) {
        this.recognitionError = recognitionError;
    }

    public Map<Integer, String> getFinalAnswers() {
        return finalAnswers;
    }

    public int getCorrectCount() {
        return correctCount;
    }

    public int getIncorrectCount() {
        return incorrectCount;
    }

    public int getUnansweredCount() {
        return unansweredCount;
    }

    public double getScore() {
        return score;
    }

    public double getMaxScore() {
        return maxScore;
    }

    public double getPercentage() {
        return percentage;
    }

    public Instant getUploadedAt() {
        return uploadedAt;
    }

    public Instant getConfirmedAt() {
        return confirmedAt;
    }

    @JsonIgnore
    public String getOwnerId() {
        return ownerId;
    }

    public void confirm(
            String studentId,
            String indexNumber,
            Map<Integer, String> answers,
            int correct,
            int incorrect,
            int unanswered,
            double score,
            double maxScore) {

        this.studentId = studentId;
        this.studentIndexNumber = indexNumber;

        this.finalAnswers = new LinkedHashMap<>(answers);

        this.correctCount = correct;
        this.incorrectCount = incorrect;
        this.unansweredCount = unanswered;

        this.score = score;
        this.maxScore = maxScore;

        this.percentage = maxScore == 0
                ? 0
                : Math.round(score * 1000.0 / maxScore) / 10.0;

        this.status = "CONFIRMING";
        this.confirmedAt = Instant.now();
    }

    public void markConfirmed() {
        this.status = "CONFIRMED";
    }
}
