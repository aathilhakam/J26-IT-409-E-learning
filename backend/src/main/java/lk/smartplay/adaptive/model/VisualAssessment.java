package lk.smartplay.adaptive.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.CompoundIndex;
import org.springframework.data.mongodb.core.mapping.Document;

import com.fasterxml.jackson.databind.PropertyNamingStrategies;
import com.fasterxml.jackson.databind.annotation.JsonNaming;

@Document("visual_assessments")
@CompoundIndex(name = "student_assessment_history", def = "{'studentId': 1, 'createdAt': -1}")
public record VisualAssessment(
        @Id String assessmentId, String studentId, Instant createdAt, AiSnapshot ai,
        TeacherScores independent, TeacherScores review, ArtworkReference artwork,
        ArtworkReference sourceArtwork, WorksheetReference worksheet) {

    public record ArtworkReference(String storageFileName, String contentType, long size) {}
    public record WorksheetReference(String storageFileName, String contentType, long size,
                                     String sourceAssetId, String title) {}

    @JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy.class)
    public record AiSnapshot(
            String assessmentId, String activityType, String activityId, String sessionId,
            String modelId, String modelVersion, String rubricVersion, ScoreScale scoreScale,
            List<FactorScore> factorScores, Instant assessedAt, Double processingDurationMs,
            String assessmentSource, String teacherReviewStatus, List<String> warnings) {}

    @JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy.class)
    public record ScoreScale(Integer minimum, Integer maximum, String rounding) {}

    @JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy.class)
    public record FactorScore(String factorId, String displayName, Double continuousScore,
                              Integer rubricLevel, String rubricLevelName) {}

    public record TeacherScores(Map<String, Integer> scores, Instant assessedAt,
                                String teacherId, String comments) {}
}
