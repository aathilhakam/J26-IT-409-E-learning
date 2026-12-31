package lk.smartplay.adaptive.controller;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;

import jakarta.validation.Valid;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.MediaTypeFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import lk.smartplay.adaptive.dto.ConfirmExamSubmissionRequest;
import lk.smartplay.adaptive.model.ExamSubmission;
import lk.smartplay.adaptive.service.ExamSubmissionService;
import lk.smartplay.adaptive.service.ExamAutoMarkingService;
import lk.smartplay.adaptive.service.TeacherAccountService;

@RestController
@RequestMapping("/api/examinations/{examinationId}/submissions")
public class ExamSubmissionController {
    private final ExamSubmissionService submissionService;
    private final TeacherAccountService accountService;
    private final ExamAutoMarkingService autoMarkingService;

    public ExamSubmissionController(
            ExamSubmissionService submissionService,
            TeacherAccountService accountService,
            ExamAutoMarkingService autoMarkingService) {
        this.submissionService = submissionService;
        this.accountService = accountService;
        this.autoMarkingService = autoMarkingService;
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<List<ExamSubmission>> upload(
            @PathVariable String examinationId,
            @RequestParam("files") List<MultipartFile> files,
            Authentication authentication) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(submissionService.upload(examinationId, ownerId(authentication), files));
    }

    @GetMapping
    public List<ExamSubmission> list(
            @PathVariable String examinationId,
            Authentication authentication) {
        return submissionService.findAll(examinationId, ownerId(authentication));
    }

    @PostMapping(value = "/auto", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<List<ExamSubmission>> uploadAndAutomaticallyMark(
            @PathVariable String examinationId,
            @RequestParam("files") List<MultipartFile> files,
            Authentication authentication) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(autoMarkingService.uploadAndMark(examinationId, ownerId(authentication), files));
    }

    @PostMapping("/{submissionId}/confirm")
    public ExamSubmission confirm(
            @PathVariable String examinationId,
            @PathVariable String submissionId,
            @Valid @RequestBody ConfirmExamSubmissionRequest request,
            Authentication authentication) {
        return submissionService.confirm(examinationId, submissionId, request, ownerId(authentication));
    }

    @GetMapping("/{submissionId}/original")
    public ResponseEntity<Resource> original(
            @PathVariable String examinationId,
            @PathVariable String submissionId,
            Authentication authentication) {
        Path file = submissionService.fileFor(examinationId, submissionId, ownerId(authentication));
        MediaType contentType = MediaTypeFactory.getMediaType(file.getFileName().toString())
                .orElse(MediaType.APPLICATION_OCTET_STREAM);
        return ResponseEntity.ok()
                .contentType(contentType)
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.inline().filename(file.getFileName().toString(), StandardCharsets.UTF_8).build().toString())
                .body(new FileSystemResource(file));
    }

    @DeleteMapping("/{submissionId}")
    public ResponseEntity<Void> delete(
            @PathVariable String examinationId,
            @PathVariable String submissionId,
            Authentication authentication) {
        submissionService.deleteSubmission(examinationId, submissionId, ownerId(authentication));
        return ResponseEntity.noContent().build();
    }

    private String ownerId(Authentication authentication) {
        return accountService.accountIdForEmail(authentication.getName());
    }
}
