package lk.smartplay.adaptive.service;

import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import lk.smartplay.adaptive.model.VisualAssessment;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

@Document("visual_practice_plans")
public record VisualPracticePlan(@Id String id, String studentId, String activity, String rubricVersion,
                                 List<String> assessmentIds, Instant createdAt, List<Suggestion> suggestions) {
    public record Suggestion(String factor, String title, String instructions, String materials,
                             String difficulty, int minutes, String rationale, String status,
                             Instant decidedAt, String decidedBy, List<Event> events) {
        public Suggestion {
            events = events == null ? List.of() : List.copyOf(events);
        }
        Instant completedAt() {
            return events.stream().filter(e -> "completed".equals(e.action())).map(Event::at).findFirst().orElse(null);
        }
        Outcome outcome() {
            return events.stream().map(Event::outcome).filter(java.util.Objects::nonNull).findFirst().orElse(null);
        }
    }

    public record Revision(String title, String difficulty, String instructions, String materials, int minutes) {}
    public record Outcome(String beforeId, String afterId, int before, int after) {}
    public record Event(String action, Instant at, String teacher, Revision revision, String comments,
                        Integer rating, Outcome outcome) {}
    public record Change(String action, int eventCount, Revision revision, String comments,
                         com.fasterxml.jackson.databind.JsonNode rating, String assessmentId) {}

    static boolean comparable(VisualAssessment r, String activity, String version, List<String> factors) {
        if (r == null || r.review() == null || r.createdAt() == null || r.ai() == null ||
                !activity.equals(r.ai().activityType()) || !version.equals(r.ai().rubricVersion())) return false;
        var scale = r.ai().scoreScale();
        var scores = r.review().scores();
        return (scale == null || (Integer.valueOf(1).equals(scale.minimum()) && Integer.valueOf(4).equals(scale.maximum())))
                && scores != null && factors.stream().allMatch(f -> {
                    Integer score = scores.get(f);
                    return score != null && score >= 1 && score <= 4;
                });
    }

    private record Exercise(String title, String task) {}
    private static final Map<String, Exercise> LIBRARY = Map.of(
        "colour_original", new Exercise("A surprising garden", "Colour a garden with colours you would rarely see there. Tell a partner about one choice."),
        "colour_detail", new Exercise("Pattern hunt", "Add dots, stripes or small shapes inside the outline. Find a place to repeat your pattern."),
        "originality", new Exercise("Something unexpected", "Imagine two things the first shape could become. Pick the more surprising idea and finish the picture."),
        "elaboration", new Exercise("Look a little closer", "Add small details that show where your picture takes place. Point out what each detail adds."),
        "colour_exploration", new Exercise("Colour neighbours", "Try two colours side by side on scrap paper. Try a different pair and use your favourite pair in the picture."),
        "visual_organisation", new Exercise("Make it stand out", "Choose what people should notice first. Use a different colour around it to help it stand out."),
        "transformation", new Exercise("Circle surprise", "Turn the circle into part of a new object. Add lines inside and outside so the circle has a new job."),
        "organisation", new Exercise("Around the circle", "Complete the circle picture. Place one small object nearby and another farther away, leaving space between them.")
    );

    private record Priority(String factor, int latest, long lowCount, boolean guided) {}

    // The caller supplies the learner's history in descending assessment order.
    static VisualPracticePlan derive(String student, List<VisualAssessment> history, String activity,
                                     String version, List<String> factors, List<VisualPracticePlan> prior) {
        if (factors == null || version.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var records = history.stream().filter(r -> comparable(r, activity, version, factors)).limit(4).toList();
        if (records.size() < 2 || records.get(0).createdAt().equals(records.get(1).createdAt()) ||
                (records.size() == 4 && records.get(2).createdAt().equals(records.get(3).createdAt()))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Two or more clearly ordered reviews are required");
        }
        var window = records.stream().limit(3).toList();
        var ids = window.stream().map(VisualAssessment::assessmentId).toList();
        var previous = prior.stream().flatMap(plan -> plan.suggestions().stream()).toList();
        var suggestions = factors.stream().filter(f -> previous.stream().noneMatch(s -> s.factor().equals(f)
                && List.of("pending", "approved", "modified", "in_progress").contains(s.status()))).map(f -> {
            var scores = window.stream().map(r -> r.review().scores().get(f)).toList();
            long low = scores.stream().filter(s -> s <= 2).count();
            return new Priority(f, scores.get(0), low, scores.contains(1));
        }).filter(p -> p.latest() <= 2)
          // Stable sort preserves rubric order on ties.
          .sorted(Comparator.comparing((Priority p) -> p.lowCount() < 2).thenComparingInt(Priority::latest))
          .limit(2).map(p -> suggest(activity, p, window.size(),
                  previous.stream().filter(s -> s.factor().equals(p.factor())).toList())).toList();
        // Evidence IDs are globally unique assessment UUIDs. Repeated requests reuse decisions.
        return new VisualPracticePlan("v1:" + String.join(":", ids), student, activity, version,
                ids, Instant.now(), suggestions);
    }

    private static Suggestion suggest(String activity, Priority priority, int count, List<Suggestion> previous) {
        String factor = priority.factor();
        String key = switch (activity) {
            case "creative_coloring" -> switch (factor) {
                case "originality" -> "colour_original";
                case "elaboration" -> "colour_detail";
                default -> factor;
            };
            default -> factor;
        };
        Exercise exercise = LIBRARY.get(key);
        var outcome = previous.stream().map(Suggestion::outcome).filter(java.util.Objects::nonNull).findFirst().orElse(null);
        boolean guided = priority.guided() || (outcome != null && outcome.after() <= outcome.before());
        boolean alternate = !previous.isEmpty() && previous.get(0).title().equals(exercise.title());
        if (alternate) exercise = switch (factor) {
            case "originality" -> new Exercise("A visitor from space", "Imagine how a visitor from space would finish the picture. Show one surprising choice.");
            case "elaboration" -> new Exercise("Tiny clues", "Add two tiny patterns that a friend can find. Show how each one fits the picture.");
            case "colour_exploration" -> new Exercise("Warm and cool", "Try one warm and one cool colour. Swap their places in a second small patch.");
            case "transformation" -> new Exercise("A moving circle", "Use the circle as part of something that moves. Add marks that show how it travels.");
            default -> new Exercise("A path for the eye", "Choose a starting point. Repeat a shape or colour to lead a friend's eyes across the picture.");
        };
        String materials = switch (activity) {
            case "creative_coloring" -> "Garden outline";
            case "picture_completion" -> "Circle worksheet";
            default -> "Blank paper with a starter shape";
        };
        String prompt = guided ? "Model one example on separate paper, then invite one attempt. "
                : "Let the learner try independently, then ask for a second variation. ";
        String reason = "Latest final level " + priority.latest() + "/4. Levels 1–2 in " + priority.lowCount()
                + " of the last " + count + " reviews. ";
        if (outcome != null) reason += "Previous linked scores: " + outcome.before() + " to " + outcome.after() + ". ";
        reason += priority.guided() ? "A recent level 1 suggests a demonstration."
                : guided ? "The linked score stayed level or fell, so start with guidance."
                : "No recent level 1, so try independent practice.";
        if (alternate) reason += " A different task avoids repeating the last suggestion.";
        return new Suggestion(factor, exercise.title(), prompt + exercise.task(), materials + ", crayons and scrap paper",
                guided ? "Guided" : "Independent", guided ? 8 : 12, reason,
                "pending", null, null, List.of());
    }
}
