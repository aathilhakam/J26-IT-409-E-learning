package lk.smartplay.adaptive.dto;

import java.util.Map;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

public record ConfirmExamSubmissionRequest(
        @NotBlank(message = "Student index number is required")
        String studentIndexNumber,
        @NotNull(message = "Reviewed answers are required")
        Map<Integer, String> answers
) {}
