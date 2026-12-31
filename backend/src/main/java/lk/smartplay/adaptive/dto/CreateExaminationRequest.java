package lk.smartplay.adaptive.dto;

import java.util.List;

public record CreateExaminationRequest(
        String title,
        String subject,
        List<QuestionRequest> questions,
        String questionPaperAssetId,
        String questionPaperFileName
) {

    public record QuestionRequest(
            Integer questionNumber,
            String correctOption,
            Double marks
    ) {
    }
}
