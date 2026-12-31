package lk.smartplay.adaptive.model;

import java.time.Instant;
import java.util.List;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document(collection = "examinations")
public class Examination {

    @Id
    private String id;

    private String ownerId;
    private String title;
    private String subject;
    private List<Question> questions;
    private String questionPaperAssetId;
    private String questionPaperFileName;
    private Instant createdAt;

    public Examination() {
    }

    public Examination(
            String ownerId,
            String title,
            String subject,
            List<Question> questions) {

        this(ownerId, title, subject, questions, null, null);
    }

    public Examination(
            String ownerId,
            String title,
            String subject,
            List<Question> questions,
            String questionPaperAssetId,
            String questionPaperFileName) {

        this.ownerId = ownerId;
        this.title = title;
        this.subject = subject;
        this.questions = List.copyOf(questions);
        this.questionPaperAssetId = questionPaperAssetId;
        this.questionPaperFileName = questionPaperFileName;
        this.createdAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getOwnerId() {
        return ownerId;
    }

    public String getTitle() {
        return title;
    }

    public String getSubject() {
        return subject;
    }

    public List<Question> getQuestions() {
        return questions;
    }

    public String getQuestionPaperAssetId() {
        return questionPaperAssetId;
    }

    public String getQuestionPaperFileName() {
        return questionPaperFileName;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public static class Question {

        private int questionNumber;
        private String correctOption;
        private double marks;

        public Question() {
        }

        public Question(
                int questionNumber,
                String correctOption,
                double marks) {

            this.questionNumber = questionNumber;
            this.correctOption = correctOption;
            this.marks = marks;
        }

        public int getQuestionNumber() {
            return questionNumber;
        }

        public String getCorrectOption() {
            return correctOption;
        }

        public double getMarks() {
            return marks;
        }
    }
}
