package lk.smartplay.adaptive.controller;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;
import lk.smartplay.adaptive.model.VisualAssessment;
import lk.smartplay.adaptive.service.TeacherAccountService;
import lk.smartplay.adaptive.service.VisualAssessmentService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/students/{studentId}/visual-assessments")
public class VisualAssessmentController {
    private final VisualAssessmentService assessments;
    private final TeacherAccountService accounts;

    public VisualAssessmentController(VisualAssessmentService assessments, TeacherAccountService accounts) {
        this.assessments = assessments;
        this.accounts = accounts;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public View create(@PathVariable String studentId, @RequestParam("file") MultipartFile file,
            @RequestParam("activity_type") String activity,
            @RequestParam(name = "activity_id", required = false) String template,
            @RequestParam(name = "session_id", required = false) String session, Authentication auth) {
        return View.of(assessments.create(studentId, teacher(auth), file, activity, template, session));
    }

    @GetMapping
    public List<View> history(@PathVariable String studentId, Authentication auth) {
        return assessments.history(studentId, teacher(auth)).stream().map(View::of).toList();
    }

    @GetMapping("/{id}")
    public View get(@PathVariable String studentId, @PathVariable String id, Authentication auth) {
        return View.of(assessments.get(studentId, id, teacher(auth)));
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
                       VisualAssessment.TeacherScores review) {
        static View of(VisualAssessment item) {
            return new View(item.assessmentId(), item.studentId(), item.ai().activityType(),
                    item.ai().activityId(), item.ai().sessionId(), item.createdAt(),
                    item.review() != null ? "reviewed" : item.independent() != null ? "pending_review" : "awaiting_independent_scores",
                    item.independent() == null ? null : item.ai(), item.independent(), item.review());
        }
    }
}
