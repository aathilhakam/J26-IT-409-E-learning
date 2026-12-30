package lk.smartplay.adaptive.controller;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import lk.smartplay.adaptive.model.LearningRecord;
import lk.smartplay.adaptive.model.Student;
import lk.smartplay.adaptive.model.TeacherAccount;
import lk.smartplay.adaptive.model.VisualAssessment;
import lk.smartplay.adaptive.service.StudentService;
import lk.smartplay.adaptive.service.ContentAssetService;
import lk.smartplay.adaptive.service.VisualAssessmentService;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "debug=false")
@AutoConfigureMockMvc
@EnabledIfEnvironmentVariable(named = "C3_LIVE_MONGO_PORT", matches = "[0-9]+")
class VisualAssessmentIntegrationTest {
    private static final String DATABASE = "smartplay_c3_test_" + UUID.randomUUID().toString().replace("-", "");
    private static final String EMAIL = "visual-owner@example.test";

    @DynamicPropertySource
    static void isolatedDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.data.mongodb.uri", () -> "mongodb://127.0.0.1:"
                + System.getenv("C3_LIVE_MONGO_PORT") + "/" + DATABASE + "?serverSelectionTimeoutMS=3000");
    }

    @Autowired MockMvc mvc;
    @Autowired MongoTemplate mongo;
    @Autowired ObjectMapper json;
    @Autowired PasswordEncoder encoder;
    @Autowired StudentService students;
    @Autowired ContentAssetService contentAssets;

    @AfterAll
    static void dropDisposableDatabase(@Autowired MongoTemplate mongo) {
        assertThat(mongo.getDb().getName()).isEqualTo(DATABASE);
        mongo.getDb().drop();
    }

    @Test
    void visualWorkflowUsesLiveInferenceAndMongo() throws Exception {
        var owner = mongo.insert(new TeacherAccount("Fixture Teacher", EMAIL, encoder.encode("fixture-password")));
        mongo.insert(new TeacherAccount("Other Teacher", "other@example.test", encoder.encode("fixture-password")));
        var student = mongo.insert(new Student("Development Fixture", "1", owner.getId()));
        mongo.insert(new LearningRecord(student.getId(), "reading", 3, 4, ""));
        String base = "/api/students/" + student.getId() + "/visual-assessments";
        var principal = user(EMAIL).roles("TEACHER");
        var login = mvc.perform(post("/api/auth/login").with(csrf()).contentType("application/json")
                .content(json.writeValueAsString(Map.of("email", EMAIL, "password", "fixture-password"))))
                .andExpect(status().isOk()).andReturn();
        var session = (org.springframework.mock.web.MockHttpSession) login.getRequest().getSession(false);
        assertThat(session).isNotNull();
        mvc.perform(get(base)).andExpect(status().isUnauthorized());
        mvc.perform(get(base).with(user(EMAIL).roles("OTHER"))).andExpect(status().isForbidden());
        mvc.perform(get(base).with(user("other@example.test").roles("TEACHER"))).andExpect(status().isNotFound());
        mvc.perform(multipart(base).file(fixture()).param("activity_type", "creative_coloring").with(principal))
                .andExpect(status().isForbidden());
        mvc.perform(multipart(base).file(fixture()).with(principal).with(csrf())).andExpect(status().isBadRequest());
        mvc.perform(multipart(base).file(fixture()).param("activity_type", "unknown").with(principal).with(csrf()))
                .andExpect(status().isBadRequest());
        mvc.perform(multipart(base).file(new MockMultipartFile("file", "invalid.png", "image/png", new byte[]{1}))
                .param("activity_type", "creative_coloring").with(principal).with(csrf())).andExpect(status().isBadRequest());

        for (String activity : new String[]{"creative_coloring", "creative_drawing", "picture_completion"}) {
            var submission = multipart(base).file(fixture()).param("activity_type", activity)
                    .param("activity_id", "fixture-template").param("session_id", "fixture-session");
            if (activity.equals("creative_coloring")) {
                submission = multipart(base).file(fixture())
                        .file(new MockMultipartFile("original_file", "original.png", "image/png", fixture().getBytes()))
                        .param("activity_type", activity)
                        .param("activity_id", "fixture-template")
                        .param("session_id", "fixture-session");
            }
            var created = mvc.perform(submission
                    .session(session).with(csrf())).andExpect(status().isCreated())
                    .andExpect(jsonPath("$.ai").doesNotExist())
                    .andExpect(jsonPath("$.reviewStatus").value("awaiting_independent_scores")).andReturn();
            String id = json.readTree(created.getResponse().getContentAsString()).get("assessmentId").asText();
            String path = base + "/" + id;
            var persisted = mongo.findById(id, VisualAssessment.class);
            assertThat(persisted.ai().activityType()).isEqualTo(activity);
            assertThat(persisted.artwork()).isNotNull();
            assertThat(persisted.sourceArtwork() != null).isEqualTo(activity.equals("creative_coloring"));
            assertThat(java.nio.file.Files.size(contentAssets.fileForVisualArtwork(artworkReference(persisted)))).isGreaterThan(0);
            mvc.perform(get(path + "/artwork").with(principal)).andExpect(status().isOk())
                    .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                    .andExpect(content().contentType("image/png"));
            mvc.perform(get(path + "/artwork").with(user("other@example.test").roles("TEACHER"))).andExpect(status().isNotFound());
            mvc.perform(get(path + "/artwork")).andExpect(status().isUnauthorized());
            if (activity.equals("creative_coloring")) {
                mvc.perform(get(path + "/source-artwork").with(principal)).andExpect(status().isOk())
                        .andExpect(content().contentType("image/png"));
                mvc.perform(get(path + "/source-artwork").with(user("other@example.test").roles("TEACHER")))
                        .andExpect(status().isNotFound());
            }
            var factors = persisted.ai().factorScores().stream().map(VisualAssessment.FactorScore::factorId).toList();
            assertThat(factors).containsExactly("originality", "elaboration",
                    activity.equals("picture_completion") ? "transformation" : "colour_exploration",
                    activity.equals("picture_completion") ? "organisation" : "visual_organisation");
            var scoreMap = Map.of(factors.get(0), 2, factors.get(1), 3, factors.get(2), 4, factors.get(3), 1);
            String scoring = json.writeValueAsString(Map.of("scores", scoreMap, "comments", "Fixture comment"));
            mvc.perform(get(path).with(principal)).andExpect(jsonPath("$.ai").doesNotExist());
            mvc.perform(post(path + "/review").with(principal).with(csrf()).contentType("application/json").content(scoring))
                    .andExpect(status().isConflict());
            mvc.perform(post(path + "/teacher-scores").with(principal).with(csrf()).contentType("application/json")
                    .content(scoring.replace("\"originality\":2", "\"originality\":2.5"))).andExpect(status().isBadRequest());
            mvc.perform(post(path + "/teacher-scores").with(principal).with(csrf()).contentType("application/json")
                    .content("{\"scores\":{\"originality\":2}}")).andExpect(status().isBadRequest());
            mvc.perform(post(path + "/teacher-scores").with(principal).with(csrf()).contentType("application/json").content(scoring))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.ai.factor_scores.length()").value(4))
                    .andExpect(jsonPath("$.independent.teacherId").value(owner.getId()))
                    .andExpect(jsonPath("$.reviewStatus").value("pending_review"));
            mvc.perform(post(path + "/teacher-scores").with(principal).with(csrf()).contentType("application/json").content(scoring))
                    .andExpect(status().isConflict());
            mvc.perform(post(path + "/review").with(principal).with(csrf()).contentType("application/json")
                    .content(scoring.replace("\"originality\":2", "\"originality\":3")))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.reviewStatus").value("reviewed"))
                    .andExpect(jsonPath("$.independent.scores.originality").value(2))
                    .andExpect(jsonPath("$.review.scores.originality").value(3));
            mvc.perform(get(path).with(user("other@example.test").roles("TEACHER"))).andExpect(status().isNotFound());
            var reviewed = mongo.findById(id, VisualAssessment.class);
            assertThat(reviewed.ai()).isEqualTo(persisted.ai());
            assertThat(reviewed.independent()).isNotNull();
            assertThat(reviewed.review()).isNotNull();
            mvc.perform(get(path + "/artwork").with(principal)).andExpect(status().isOk());
            if (activity.equals("creative_coloring")) exerciseUpstreamFailures(student.getId(), owner.getId(), persisted);
        }
        mvc.perform(get(base).session(session)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(3));
        mvc.perform(get("/api/students/" + student.getId() + "/records").with(principal))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].domain").value("reading"));
    }

    private void exerciseUpstreamFailures(String student, String teacher, VisualAssessment saved) throws Exception {
        var server = HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        var body = new java.util.concurrent.atomic.AtomicReference<>(json.writeValueAsBytes(saved.ai()));
        server.createContext("/predict/image", exchange -> {
            exchange.getRequestBody().readAllBytes();
            byte[] bytes = body.get();
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            try (var out = exchange.getResponseBody()) { out.write(bytes); }
        });
        var local = new VisualAssessmentService(students, contentAssets, mongo, RestClient.builder().messageConverters(converters ->
                converters.forEach(converter -> {
                    if (converter instanceof org.springframework.http.converter.json.MappingJackson2HttpMessageConverter jackson) {
                        jackson.setObjectMapper(json);
                    }
                })), "http://127.0.0.1:" + server.getAddress().getPort(), Duration.ofSeconds(1), Duration.ofSeconds(2));
        server.start();
        try {
            long filesBefore = java.nio.file.Files.list(java.nio.file.Path.of("./data/content")).count();
            assertThatThrownBy(() -> replay(local, student, teacher, saved)).isInstanceOfSatisfying(
                    ResponseStatusException.class, ex -> assertThat(ex.getStatusCode().value()).isEqualTo(409));
            assertThat(java.nio.file.Files.list(java.nio.file.Path.of("./data/content")).count()).isEqualTo(filesBefore);
            var invalid = (com.fasterxml.jackson.databind.node.ObjectNode) json.readTree(body.get());
            ((com.fasterxml.jackson.databind.node.ObjectNode) invalid.get("factor_scores").get(0)).put("continuous_score", 5);
            body.set(json.writeValueAsBytes(invalid));
            assertThatThrownBy(() -> replay(local, student, teacher, saved)).isInstanceOfSatisfying(
                    ResponseStatusException.class, ex -> assertThat(ex.getStatusCode().value()).isEqualTo(502));
        } finally { server.stop(0); }
        assertThatThrownBy(() -> replay(local, student, teacher, saved)).isInstanceOfSatisfying(
                ResponseStatusException.class, ex -> assertThat(ex.getStatusCode().value()).isEqualTo(503));
    }

    private ContentAssetService.VisualArtworkFile artworkReference(VisualAssessment item) {
        return new ContentAssetService.VisualArtworkFile(item.studentId(), item.assessmentId(),
                item.artwork().storageFileName(), item.artwork().contentType(), item.artwork().size());
    }

    private void replay(VisualAssessmentService service, String student, String teacher, VisualAssessment saved) throws Exception {
        service.create(student, teacher, fixture(), saved.ai().activityType(), saved.ai().activityId(), saved.ai().sessionId());
    }

    private static MockMultipartFile fixture() throws Exception {
        var image = new BufferedImage(120, 90, BufferedImage.TYPE_INT_RGB);
        var graphics = image.createGraphics();
        graphics.setColor(java.awt.Color.WHITE);
        graphics.fillRect(0, 0, 120, 90);
        graphics.setColor(java.awt.Color.BLUE);
        graphics.fillOval(20, 15, 60, 55);
        graphics.dispose();
        var stream = new ByteArrayOutputStream();
        ImageIO.write(image, "PNG", stream);
        return new MockMultipartFile("file", "fixture.png", "image/png", stream.toByteArray());
    }
}
