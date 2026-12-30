package lk.smartplay.adaptive.service;

import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import com.fasterxml.jackson.databind.JsonNode;
import lk.smartplay.adaptive.model.VisualAssessment;
import lk.smartplay.adaptive.model.VisualAssessment.AiSnapshot;
import lk.smartplay.adaptive.model.VisualAssessment.ScoreScale;
import lk.smartplay.adaptive.model.VisualAssessment.TeacherScores;
import lk.smartplay.adaptive.model.VisualAssessment.ArtworkReference;
import lk.smartplay.adaptive.model.VisualAssessment.WorksheetReference;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.MongoOperations;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestClientException;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@Service
public class VisualAssessmentService {
    private static final List<String> ART = List.of("originality", "elaboration", "colour_exploration", "visual_organisation");
    private static final Map<String, List<String>> FACTORS = Map.of(
            "creative_coloring", ART, "creative_drawing", ART,
            "picture_completion", List.of("originality", "elaboration", "transformation", "organisation"));
    private static final Map<String, String> MODELS = Map.of(
            "creative_coloring", "c3-visual-colouring", "creative_drawing", "c3-visual-drawing",
            "picture_completion", "c3-visual-picture-completion");
    private static final List<String> LEVELS = List.of("Emerging", "Developing", "Evident", "Strong Evidence");
    private static final long MAX_BYTES = 15L * 1024 * 1024;

    private final StudentService students;
    private final ContentAssetService artworkStorage;
    private final MongoOperations mongo;
    private final RestClient inference;

    public VisualAssessmentService(StudentService students, ContentAssetService artworkStorage,
            MongoOperations mongo, RestClient.Builder builder,
            @Value("${smartplay.visual.inference-url:http://127.0.0.1:8003}") String baseUrl,
            @Value("${smartplay.visual.connect-timeout:2s}") Duration connectTimeout,
            @Value("${smartplay.visual.read-timeout:15s}") Duration readTimeout) {
        this.students = students;
        this.artworkStorage = artworkStorage;
        this.mongo = mongo;
        URI url = URI.create(baseUrl);
        if (!List.of("http", "https").contains(url.getScheme()) || url.getHost() == null
                || url.getUserInfo() != null || url.getQuery() != null || url.getFragment() != null) {
            throw new IllegalArgumentException("Invalid visual inference service URL");
        }
        var http = HttpClient.newBuilder().connectTimeout(connectTimeout)
                .followRedirects(HttpClient.Redirect.NEVER).build();
        var factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(readTimeout);
        inference = builder.baseUrl(baseUrl).requestFactory(factory).build();
    }

    public VisualAssessment create(String studentId, String teacher, MultipartFile file,
                                   String activity, String template, String session) {
        return create(studentId, teacher, file, activity, template, session, null);
    }

    public VisualAssessment create(String studentId, String teacher, MultipartFile file,
                                   String activity, String template, String session, String worksheetAssetId) {
        return create(studentId, teacher, file, activity, template, session, worksheetAssetId, null);
    }

    public VisualAssessment create(String studentId, String teacher, MultipartFile file,
                                   String activity, String template, String session, String worksheetAssetId,
                                   MultipartFile originalFile) {
        students.findById(studentId, teacher);
        if (activity == null || !FACTORS.containsKey(activity)) throw error(HttpStatus.BAD_REQUEST, "Unsupported activity type");
        if (file.isEmpty()) throw error(HttpStatus.BAD_REQUEST, "Artwork is required");
        if (file.getSize() > MAX_BYTES) throw error(HttpStatus.PAYLOAD_TOO_LARGE, "Artwork exceeds 15 MiB");
        if (originalFile != null && originalFile.getSize() > MAX_BYTES) throw error(HttpStatus.PAYLOAD_TOO_LARGE, "Original image exceeds 15 MiB");
        if (tooLong(template, 128) || tooLong(session, 128)) throw error(HttpStatus.BAD_REQUEST, "Activity and session IDs must be at most 128 characters");
        var parts = new LinkedMultiValueMap<String, Object>();
        try {
            parts.add("file", new ByteArrayResource(file.getBytes()) {
                @Override public String getFilename() { return "artwork"; }
            });
        } catch (java.io.IOException ex) {
            throw error(HttpStatus.BAD_REQUEST, "Artwork could not be read");
        }
        parts.add("activity_type", activity);
        if (template != null) parts.add("activity_id", template);
        if (session != null) parts.add("session_id", session);
        AiSnapshot ai;
        try {
            ai = inference.post().uri("/predict/image").contentType(MediaType.MULTIPART_FORM_DATA)
                    .body(parts).retrieve().body(AiSnapshot.class);
        } catch (RestClientResponseException ex) {
            switch (ex.getStatusCode().value()) {
                case 400, 422 -> throw error(HttpStatus.BAD_REQUEST, "Visual service rejected the assessment input");
                case 413 -> throw error(HttpStatus.PAYLOAD_TOO_LARGE, "Artwork exceeds the image size limits");
                case 415 -> throw error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Artwork must be a PNG or JPEG");
                default -> throw error(HttpStatus.BAD_GATEWAY, "Visual inference service could not complete the assessment");
            }
        } catch (ResourceAccessException ex) {
            if (ex.getCause() instanceof java.net.SocketTimeoutException
                    || ex.getCause() instanceof java.net.http.HttpTimeoutException) {
                throw error(HttpStatus.GATEWAY_TIMEOUT, "Visual inference service timed out");
            }
            throw error(HttpStatus.SERVICE_UNAVAILABLE, "Visual inference service is unreachable");
        } catch (RestClientException ex) {
            throw error(HttpStatus.BAD_GATEWAY, "Invalid visual inference response");
        }
        validate(ai, activity, template, session);
        var stored = artworkStorage.storeVisualArtwork(studentId, ai.assessmentId(), file);
        ContentAssetService.VisualArtworkFile storedOriginal = null;
        ContentAssetService.VisualWorksheetFile worksheetFile = null;
        try {
            if (originalFile != null && !originalFile.isEmpty()) {
                storedOriginal = artworkStorage.storeVisualArtwork(studentId, ai.assessmentId(), originalFile);
            }
            if (worksheetAssetId != null && !worksheetAssetId.isBlank()) {
                if (!Objects.equals(template, worksheetAssetId)) throw error(HttpStatus.BAD_REQUEST, "Worksheet and activity IDs must match");
                worksheetFile = artworkStorage.snapshotVisualWorksheet(teacher, studentId, ai.assessmentId(), worksheetAssetId);
            }
        } catch (RuntimeException ex) {
            cleanupArtwork(stored, ex);
            cleanupArtwork(storedOriginal, ex);
            throw ex;
        }
        var reference = new ArtworkReference(stored.storageFileName(), stored.contentType(), stored.size());
        var originalReference = storedOriginal == null ? null : new ArtworkReference(
                storedOriginal.storageFileName(), storedOriginal.contentType(), storedOriginal.size());
        var worksheet = worksheetFile == null ? null : new WorksheetReference(worksheetFile.storageFileName(),
                worksheetFile.contentType(), worksheetFile.size(), worksheetFile.sourceAssetId(), worksheetFile.title());
        try {
            return mongo.insert(new VisualAssessment(ai.assessmentId(), studentId, Instant.now(), ai, null, null,
                    reference, originalReference, worksheet));
        } catch (DuplicateKeyException ex) {
            cleanupArtwork(stored, ex);
            cleanupArtwork(storedOriginal, ex);
            cleanupWorksheet(worksheetFile, ex);
            throw error(HttpStatus.CONFLICT, "Assessment already exists");
        } catch (RuntimeException ex) {
            cleanupArtwork(stored, ex);
            cleanupArtwork(storedOriginal, ex);
            cleanupWorksheet(worksheetFile, ex);
            throw ex;
        }
    }

    public ContentAssetService.VisualArtworkFile artwork(String studentId, String id, String teacher) {
        var assessment = get(studentId, id, teacher);
        var reference = assessment.artwork();
        if (reference == null) throw error(HttpStatus.NOT_FOUND, "Artwork is unavailable for this assessment");
        return new ContentAssetService.VisualArtworkFile(studentId, id, reference.storageFileName(),
                reference.contentType(), reference.size());
    }

    public ContentAssetService.VisualWorksheetFile worksheet(String studentId, String id, String teacher) {
        var assessment = get(studentId, id, teacher);
        var reference = assessment.worksheet();
        if (reference == null) throw error(HttpStatus.NOT_FOUND, "No teacher worksheet was stored for this assessment");
        return new ContentAssetService.VisualWorksheetFile(studentId, id, reference.storageFileName(),
                reference.contentType(), reference.size(), reference.sourceAssetId(), reference.title());
    }

    public ContentAssetService.VisualArtworkFile sourceArtwork(String studentId, String id, String teacher) {
        var assessment = get(studentId, id, teacher);
        var reference = assessment.sourceArtwork();
        if (reference == null) throw error(HttpStatus.NOT_FOUND, "Original captured artwork is unavailable");
        return new ContentAssetService.VisualArtworkFile(studentId, id, reference.storageFileName(),
                reference.contentType(), reference.size());
    }

    private void cleanupArtwork(ContentAssetService.VisualArtworkFile stored, RuntimeException failure) {
        if (stored == null) return;
        try { artworkStorage.deleteVisualArtwork(stored); }
        catch (RuntimeException cleanupFailure) { failure.addSuppressed(cleanupFailure); }
    }

    private void cleanupWorksheet(ContentAssetService.VisualWorksheetFile stored, RuntimeException failure) {
        if (stored == null) return;
        try { artworkStorage.deleteVisualWorksheet(stored); }
        catch (RuntimeException cleanupFailure) { failure.addSuppressed(cleanupFailure); }
    }

    public VisualAssessment get(String studentId, String id, String teacher) {
        students.findById(studentId, teacher);
        var result = mongo.findOne(scoped(studentId, id), VisualAssessment.class);
        if (result == null) throw error(HttpStatus.NOT_FOUND, "Visual assessment not found");
        return result;
    }

    public List<VisualAssessment> history(String studentId, String teacher) {
        students.findById(studentId, teacher);
        return mongo.find(Query.query(Criteria.where("studentId").is(studentId))
                .with(Sort.by(Sort.Direction.DESC, "createdAt")), VisualAssessment.class);
    }

    public List<VisualPracticePlan> plans(String studentId, String teacher, String activity, String version) {
        students.findById(studentId, teacher);
        return mongo.find(Query.query(Criteria.where("studentId").is(studentId).and("activity").is(activity)
                .and("rubricVersion").is(version)).with(Sort.by(Sort.Direction.DESC, "createdAt")), VisualPracticePlan.class);
    }

    public VisualPracticePlan practice(String studentId, String teacher, String activity, String version,
                                       List<String> evidence, boolean generate) {
        var prior = plans(studentId, teacher, activity, version);
        var stored = prior.stream().filter(p -> p.assessmentIds().equals(evidence)).findFirst().orElse(null);
        if (stored != null || !generate) return stored;
        var plan = VisualPracticePlan.derive(studentId, history(studentId, teacher), activity, version, FACTORS.get(activity), prior);
        if (!plan.assessmentIds().equals(evidence)) throw error(HttpStatus.CONFLICT, "Refresh the profile");
        if (plan.suggestions().isEmpty()) throw error(HttpStatus.CONFLICT, "No uncovered priorities");
        try {
            return mongo.insert(plan);
        } catch (DuplicateKeyException concurrentInsert) {
            return mongo.findOne(Query.query(Criteria.where("_id").is(plan.id()).and("studentId").is(studentId)), VisualPracticePlan.class);
        }
    }

    public VisualPracticePlan changePractice(String studentId, String teacher, String planId, String factor,
                                             VisualPracticePlan.Change change) {
        students.findById(studentId, teacher);
        var scope = Criteria.where("_id").is(planId).and("studentId").is(studentId);
        var plan = mongo.findOne(Query.query(scope), VisualPracticePlan.class);
        if (plan == null) throw error(HttpStatus.NOT_FOUND, "Practice plan not found");
        int index = plan.suggestions().stream().map(VisualPracticePlan.Suggestion::factor).toList().indexOf(factor);
        if (index < 0) throw error(HttpStatus.BAD_REQUEST, "Unknown practice factor");
        var item = plan.suggestions().get(index);
        String action = change.action();
        if (action == null || tooLong(change.comments(), 2000)) throw error(HttpStatus.BAD_REQUEST, "Invalid practice feedback");
        var rating = change.rating();
        if (rating != null && !rating.isNull() && (!rating.isIntegralNumber() || !rating.canConvertToInt()
                || rating.intValue() < 1 || rating.intValue() > 5)) throw error(HttpStatus.BAD_REQUEST, "Invalid rating");
        boolean allowed = switch (action) {
            case "approved", "rejected" -> item.status().equals("pending");
            case "modified" -> List.of("pending", "approved", "modified").contains(item.status());
            case "in_progress" -> List.of("approved", "modified").contains(item.status());
            case "completed" -> item.status().equals("in_progress");
            case "link" -> item.status().equals("completed") && item.outcome() == null;
            case "feedback" -> (change.comments() != null && !change.comments().isBlank()) || (rating != null && !rating.isNull());
            default -> false;
        };
        if (!allowed || change.eventCount() != item.events().size()) throw error(HttpStatus.CONFLICT, "Refresh practice history");
        var edit = change.revision();
        if (action.equals("modified")) {
            if (edit == null || blankOrLong(edit.title(), 120) || blankOrLong(edit.instructions(), 2000)
                    || blankOrLong(edit.materials(), 500) || edit.minutes() < 1 || edit.minutes() > 120
                    || !("Guided".equals(edit.difficulty()) || "Independent".equals(edit.difficulty()))) {
                throw error(HttpStatus.BAD_REQUEST, "Invalid practice revision");
            }
        } else if (edit != null) throw error(HttpStatus.BAD_REQUEST, "Unexpected revision");

        VisualPracticePlan.Outcome outcome = null;
        if (action.equals("link")) {
            var before = get(studentId, plan.assessmentIds().get(0), teacher);
            var after = get(studentId, change.assessmentId(), teacher);
            var factors = FACTORS.get(plan.activity());
            if (!VisualPracticePlan.comparable(before, plan.activity(), plan.rubricVersion(), factors)
                    || !VisualPracticePlan.comparable(after, plan.activity(), plan.rubricVersion(), factors)
                    || item.completedAt() == null || !after.createdAt().isAfter(item.completedAt())
                    || !after.createdAt().isAfter(before.createdAt())) {
                throw error(HttpStatus.BAD_REQUEST, "Choose a comparable assessment after completion");
            }
            outcome = new VisualPracticePlan.Outcome(before.assessmentId(), after.assessmentId(),
                    before.review().scores().get(factor), after.review().scores().get(factor));
        }
        Instant now = Instant.now();
        var event = new VisualPracticePlan.Event(action, now, teacher, edit, change.comments(),
                rating == null || rating.isNull() ? null : rating.intValue(), outcome);
        String path = "suggestions." + index + ".";
        var update = new Update().push(path + "events", event);
        if (!action.equals("feedback") && !action.equals("link")) update.set(path + "status", action);
        if (item.status().equals("pending") && !action.equals("feedback")) {
            update.set(path + "decidedAt", now).set(path + "decidedBy", teacher);
        }
        var updated = mongo.findAndModify(Query.query(scope.and(path + "status").is(item.status())
                        .and(path + "events." + item.events().size()).exists(false)), update,
                FindAndModifyOptions.options().returnNew(true), VisualPracticePlan.class);
        if (updated == null) throw error(HttpStatus.CONFLICT, "Refresh practice history");
        return updated;
    }

    private static boolean blankOrLong(String value, int max) {
        return value == null || value.isBlank() || value.length() > max;
    }

    public VisualAssessment recordTeacher(String studentId, String id, String teacher,
                                           Map<String, JsonNode> input, String comments, boolean review) {
        var existing = get(studentId, id, teacher);
        if (tooLong(comments, 2000)) throw error(HttpStatus.BAD_REQUEST, "Comments must be at most 2000 characters");
        var factors = FACTORS.get(existing.ai().activityType());
        var scores = new LinkedHashMap<String, Integer>();
        if (input == null || !input.keySet().equals(new HashSet<>(factors))) {
            throw error(HttpStatus.BAD_REQUEST, "Provide exactly the activity's rubric factors");
        }
        for (String factor : factors) {
            JsonNode n = input.get(factor);
            if (n == null || !n.isIntegralNumber() || !n.canConvertToInt() || n.intValue() < 1 || n.intValue() > 4) {
                throw error(HttpStatus.BAD_REQUEST, "Rubric scores must be whole numbers from 1 to 4");
            }
            scores.put(factor, n.intValue());
        }
        String field = review ? "review" : "independent";
        Query query = scoped(studentId, id).addCriteria(Criteria.where(field).is(null));
        if (review) query.addCriteria(Criteria.where("independent").ne(null));
        VisualAssessment updated = mongo.findAndModify(query,
                Update.update(field, new TeacherScores(scores, Instant.now(), teacher, comments)),
                FindAndModifyOptions.options().returnNew(true), VisualAssessment.class);
        if (updated == null) throw error(HttpStatus.CONFLICT, "Teacher assessment is already recorded or independent scoring is required");
        return updated;
    }

    private static Query scoped(String studentId, String id) {
        return Query.query(Criteria.where("assessmentId").is(id).and("studentId").is(studentId));
    }

    private static boolean tooLong(String value, int limit) { return value != null && value.length() > limit; }

    private static void validate(AiSnapshot ai, String activity, String template, String session) {
        var invalid = error(HttpStatus.BAD_GATEWAY, "Invalid visual inference response");
        if (ai == null || !activity.equals(ai.activityType()) || !Objects.equals(template, ai.activityId())
                || !Objects.equals(session, ai.sessionId()) || !MODELS.get(activity).equals(ai.modelId())
                || !"1".equals(ai.modelVersion()) || !"visual-draft-1".equals(ai.rubricVersion())
                || !new ScoreScale(1, 4, "nearest, ties to even").equals(ai.scoreScale())
                || !"AI estimate".equals(ai.assessmentSource()) || !"pending".equals(ai.teacherReviewStatus())
                || ai.assessedAt() == null || ai.processingDurationMs() == null
                || !Double.isFinite(ai.processingDurationMs()) || ai.processingDurationMs() < 0
                || ai.warnings() == null || ai.warnings().stream().anyMatch(Objects::isNull)
                || ai.factorScores() == null || ai.factorScores().size() != 4 || ai.assessmentId() == null) throw invalid;
        try {
            if (!UUID.fromString(ai.assessmentId()).toString().equals(ai.assessmentId())) throw invalid;
        } catch (IllegalArgumentException ex) { throw invalid; }
        for (int i = 0; i < 4; i++) {
            var factor = ai.factorScores().get(i);
            if (factor == null || !FACTORS.get(activity).get(i).equals(factor.factorId())
                    || factor.displayName() == null || factor.displayName().isBlank()
                    || factor.continuousScore() == null || !Double.isFinite(factor.continuousScore())
                    || factor.continuousScore() < 1 || factor.continuousScore() > 4
                    || factor.rubricLevel() == null || factor.rubricLevel() != (int) Math.rint(factor.continuousScore())
                    || !LEVELS.get(factor.rubricLevel() - 1).equals(factor.rubricLevelName())) throw invalid;
        }
    }

    private static ResponseStatusException error(HttpStatus status, String message) {
        return new ResponseStatusException(status, message);
    }
}
