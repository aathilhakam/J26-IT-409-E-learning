package lk.smartplay.adaptive.controller;

import java.time.Instant;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;
import lk.smartplay.adaptive.model.VisualAssessment;
import lk.smartplay.adaptive.service.TeacherAccountService;
import lk.smartplay.adaptive.service.VisualAssessmentService;
import lk.smartplay.adaptive.service.VisualPracticePlan;
import lk.smartplay.adaptive.service.ContentAssetService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/students/{studentId}/visual-assessments")
public class VisualAssessmentController {
    private final VisualAssessmentService assessments;
    private final TeacherAccountService accounts;
    private final ContentAssetService artworkStorage;

    public VisualAssessmentController(VisualAssessmentService assessments, TeacherAccountService accounts, ContentAssetService artworkStorage) {
        this.assessments = assessments;
        this.accounts = accounts;
        this.artworkStorage = artworkStorage;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public View create(@PathVariable String studentId, @RequestParam("file") MultipartFile file,
            @RequestParam("activity_type") String activity,
            @RequestParam(name = "activity_id", required = false) String template,
            @RequestParam(name = "worksheet_id", required = false) String worksheetId,
            @RequestParam(name = "session_id", required = false) String session,
            @RequestParam(name = "original_file", required = false) MultipartFile originalFile, Authentication auth) {
        return View.of(assessments.create(studentId, teacher(auth), file, activity, template, session, worksheetId, originalFile));
    }

    @GetMapping
    public List<View> history(@PathVariable String studentId, Authentication auth) {
        return assessments.history(studentId, teacher(auth)).stream().map(View::of).toList();
    }

    @GetMapping("/practice")
    public ResponseEntity<VisualPracticePlan> practice(@PathVariable String studentId, Authentication auth,
            @RequestParam String activity, @RequestParam String version, @RequestParam List<String> evidence) {
        var plan = assessments.practice(studentId, teacher(auth), activity, version, evidence, false);
        return plan == null ? ResponseEntity.noContent().build() : ResponseEntity.ok(plan);
    }

    @PostMapping("/practice")
    public VisualPracticePlan generate(@PathVariable String studentId, Authentication auth,
            @RequestParam String activity, @RequestParam String version, @RequestParam List<String> evidence) {
        return assessments.practice(studentId, teacher(auth), activity, version, evidence, true);
    }

    @PostMapping("/practice/{factor}")
    public VisualPracticePlan decide(@PathVariable String studentId, Authentication auth, @PathVariable String factor,
            @RequestParam String activity, @RequestParam String version, @RequestParam List<String> evidence,
            @RequestParam boolean approve) {
        String teacher = teacher(auth);
        var plan = assessments.practice(studentId, teacher, activity, version, evidence, false);
        if (plan == null) throw new org.springframework.web.server.ResponseStatusException(HttpStatus.NOT_FOUND);
        return assessments.changePractice(studentId, teacher, plan.id(), factor,
                new VisualPracticePlan.Change(approve ? "approved" : "rejected", 0, null, null, null, null));
    }

    @GetMapping("/practice/history")
    public List<VisualPracticePlan> plans(@PathVariable String studentId, Authentication auth,
            @RequestParam String activity, @RequestParam String version) {
        return assessments.plans(studentId, teacher(auth), activity, version);
    }

    @PostMapping("/practice/{planId}/{factor}")
    public VisualPracticePlan changePractice(@PathVariable String studentId, Authentication auth,
            @PathVariable String planId, @PathVariable String factor, @RequestBody VisualPracticePlan.Change change) {
        return assessments.changePractice(studentId, teacher(auth), planId, factor, change);
    }

    @GetMapping("/{id}")
    public View get(@PathVariable String studentId, @PathVariable String id, Authentication auth) {
        return View.of(assessments.get(studentId, id, teacher(auth)));
    }

    @GetMapping("/{id}/artwork")
    public ResponseEntity<Resource> artwork(@PathVariable String studentId, @PathVariable String id, Authentication auth) {
        var artwork = assessments.artwork(studentId, id, teacher(auth));
        Path file = artworkStorage.fileForVisualArtwork(artwork);
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(artwork.contentType()))
                .contentLength(artwork.size()).cacheControl(CacheControl.noStore())
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline()
                        .filename("artwork", StandardCharsets.UTF_8).build().toString())
                .body(new FileSystemResource(file));
    }

    @GetMapping("/{id}/source-artwork")
    public ResponseEntity<Resource> sourceArtwork(@PathVariable String studentId, @PathVariable String id, Authentication auth) {
        var source = assessments.sourceArtwork(studentId, id, teacher(auth));
        Path file = artworkStorage.fileForVisualArtwork(source);
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(source.contentType()))
                .contentLength(source.size()).cacheControl(CacheControl.noStore())
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline()
                        .filename("original-artwork", StandardCharsets.UTF_8).build().toString())
                .body(new FileSystemResource(file));
    }

    @GetMapping("/{id}/worksheet")
    public ResponseEntity<Resource> worksheet(@PathVariable String studentId, @PathVariable String id, Authentication auth) {
        var worksheet = assessments.worksheet(studentId, id, teacher(auth));
        Path file = artworkStorage.fileForVisualWorksheet(worksheet);
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(worksheet.contentType()))
                .contentLength(worksheet.size()).cacheControl(CacheControl.noStore())
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline()
                        .filename("worksheet", StandardCharsets.UTF_8).build().toString())
                .body(new FileSystemResource(file));
    }

    @PostMapping("/{id}/teacher-scores")
    public View independent(@PathVariable String studentId, @PathVariable String id,
                            @RequestBody Scoring request, Authentication auth) {
        return View.of(assessments.recordTeacher(studentId, id, teacher(auth), request.scores(), request.comments(), false));
    }

    @PostMapping("/{id}/review")
    public View review(@PathVariable String studentId, @PathVariable String id,
                       @RequestBody Scoring request, Authentication auth) {
        return View.of(assessments.recordTeacher(studentId, id, teacher(auth), request.scores(), request.comments(), true));
    }

    private String teacher(Authentication auth) { return accounts.accountIdForEmail(auth.getName()); }

    public record Scoring(Map<String, JsonNode> scores, String comments) {}

    public record View(String assessmentId, String studentId, String activityType, String activityId,
                       String sessionId, Instant createdAt, String reviewStatus,
                       VisualAssessment.AiSnapshot ai, VisualAssessment.TeacherScores independent,
                       VisualAssessment.TeacherScores review, boolean artworkAvailable,
                       boolean sourceArtworkAvailable, boolean worksheetAvailable, String worksheetTitle) {
        static View of(VisualAssessment item) {
            return new View(item.assessmentId(), item.studentId(), item.ai().activityType(),
                    item.ai().activityId(), item.ai().sessionId(), item.createdAt(),
                    item.review() != null ? "reviewed" : item.independent() != null ? "pending_review" : "awaiting_independent_scores",
                    item.independent() == null ? null : item.ai(), item.independent(), item.review(),
                    item.artwork() != null, item.sourceArtwork() != null, item.worksheet() != null,
                    item.worksheet() == null ? null : item.worksheet().title());
        }
    }
}
