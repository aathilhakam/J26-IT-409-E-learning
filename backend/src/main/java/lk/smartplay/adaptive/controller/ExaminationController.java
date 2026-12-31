package lk.smartplay.adaptive.controller;

import java.util.List;
import java.util.ArrayList;
import java.util.Locale;
import java.util.Set;
import java.io.IOException;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.usermodel.WorkbookFactory;

import lk.smartplay.adaptive.dto.CreateExaminationRequest;
import lk.smartplay.adaptive.model.Examination;
import lk.smartplay.adaptive.service.ExaminationService;
import lk.smartplay.adaptive.service.OmrClient;
import lk.smartplay.adaptive.service.TeacherAccountService;
import lk.smartplay.adaptive.service.ContentAssetService;

@RestController
@RequestMapping("/api/examinations")
public class ExaminationController {

    private final ExaminationService examinationService;
    private final TeacherAccountService accountService;
    private final OmrClient omrClient;
    private final ContentAssetService contentAssetService;

    public ExaminationController(
            ExaminationService examinationService,
            TeacherAccountService accountService,
            OmrClient omrClient,
            ContentAssetService contentAssetService) {

        this.examinationService = examinationService;
        this.accountService = accountService;
        this.omrClient = omrClient;
        this.contentAssetService = contentAssetService;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Examination createExamination(
            @RequestBody CreateExaminationRequest request,
            Authentication authentication) {

        String ownerId = ownerId(authentication);
        if (request != null && request.questionPaperAssetId() != null &&
                !request.questionPaperAssetId().isBlank()) {
            contentAssetService.findOwned(request.questionPaperAssetId(), ownerId);
        }

        return examinationService.create(
                request,
                ownerId
        );
    }

    @PostMapping(value = "/answer-sheet", consumes = org.springframework.http.MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public Examination createFromAnswerSheet(
            @RequestParam String title,
            @RequestParam String subject,
            @RequestParam double marksPerQuestion,
            @RequestParam String questionPaperAssetId,
            @RequestParam String questionPaperFileName,
            @RequestParam("file") org.springframework.web.multipart.MultipartFile file,
            Authentication authentication) {

        String ownerId = ownerId(authentication);
        contentAssetService.findOwned(questionPaperAssetId, ownerId);
        if (!Double.isFinite(marksPerQuestion) || marksPerQuestion <= 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Marks per question must be a positive number");
        }
        if (file == null || file.isEmpty() || file.getOriginalFilename() == null ||
                !file.getOriginalFilename().toLowerCase(Locale.ROOT).endsWith(".xlsx")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose an Excel .xlsx answer sheet");
        }

        List<CreateExaminationRequest.QuestionRequest> questions = readExcelAnswerSheet(file, marksPerQuestion);
        return examinationService.create(
                new CreateExaminationRequest(title, subject, questions, questionPaperAssetId, questionPaperFileName),
                ownerId);
    }

    private List<CreateExaminationRequest.QuestionRequest> readExcelAnswerSheet(
            org.springframework.web.multipart.MultipartFile file,
            double marksPerQuestion) {

        try (Workbook workbook = WorkbookFactory.create(file.getInputStream())) {
            if (workbook.getNumberOfSheets() == 0) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The Excel answer sheet has no worksheet");
            }
            Sheet sheet = workbook.getSheetAt(0);
            DataFormatter formatter = new DataFormatter();
            int headerRowIndex = -1;
            int questionColumn = -1;
            int answerColumn = -1;

            for (int rowIndex = sheet.getFirstRowNum(); rowIndex <= Math.min(sheet.getLastRowNum(), sheet.getFirstRowNum() + 20); rowIndex++) {
                Row row = sheet.getRow(rowIndex);
                if (row == null) continue;
                for (int column = row.getFirstCellNum(); column >= 0 && column < row.getLastCellNum(); column++) {
                    String header = normalizeHeader(formatter.formatCellValue(row.getCell(column)));
                    if (Set.of("questionnumber", "questionno", "question", "number", "qno", "q").contains(header)) questionColumn = column;
                    if (Set.of("correctoption", "correctanswer", "answer", "option", "key").contains(header)) answerColumn = column;
                }
                if (questionColumn >= 0 && answerColumn >= 0) {
                    headerRowIndex = rowIndex;
                    break;
                }
                questionColumn = -1;
                answerColumn = -1;
            }

            if (headerRowIndex < 0) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                        "The first worksheet needs headers for question number and correct answer");
            }

            List<CreateExaminationRequest.QuestionRequest> questions = new ArrayList<>();
            for (int rowIndex = headerRowIndex + 1; rowIndex <= sheet.getLastRowNum(); rowIndex++) {
                Row row = sheet.getRow(rowIndex);
                if (row == null) continue;
                String numberText = formatter.formatCellValue(row.getCell(questionColumn)).trim();
                String answer = formatter.formatCellValue(row.getCell(answerColumn)).trim().toUpperCase(Locale.ROOT);
                if (numberText.isEmpty() && answer.isEmpty()) continue;
                if (answer.matches("[1-4]")) {
                    answer = String.valueOf((char) ('A' + Integer.parseInt(answer) - 1));
                }
                try {
                    double numericNumber = Double.parseDouble(numberText);
                    if (!Double.isFinite(numericNumber) || numericNumber != Math.rint(numericNumber)) throw new NumberFormatException();
                    questions.add(new CreateExaminationRequest.QuestionRequest((int) numericNumber, answer, marksPerQuestion));
                } catch (NumberFormatException exception) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                            "Excel row " + (rowIndex + 1) + " needs a whole question number and answer A, B, C or D");
                }
            }
            if (questions.isEmpty()) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The Excel answer sheet contains no answers");
            }
            return questions;
        } catch (IOException exception) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read the Excel answer sheet", exception);
        }
    }

    private String normalizeHeader(String value) {
        return value == null ? "" : value.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
    }

    @PostMapping(value = "/scan-answer-key", consumes = org.springframework.http.MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public Examination createFromScannedAnswerKey(
            @RequestParam String title,
            @RequestParam String subject,
            @RequestParam(defaultValue = "5") double marksPerQuestion,
            @RequestParam("file") org.springframework.web.multipart.MultipartFile file,
            Authentication authentication) {
        OmrClient.ScanResult scan = omrClient.scanKey(file);
        List<CreateExaminationRequest.QuestionRequest> questions = new java.util.ArrayList<>();
        for (int i = 0; i < scan.answers().size(); i++) {
            questions.add(new CreateExaminationRequest.QuestionRequest(i + 1, scan.answers().get(i), marksPerQuestion));
        }
        return examinationService.create(new CreateExaminationRequest(title, subject, questions, null, null), ownerId(authentication));
    }

    @GetMapping
    public List<Examination> getExaminations(
            Authentication authentication) {

        return examinationService.findAll(
                ownerId(authentication)
        );
    }

    @GetMapping("/{examinationId}")
    public Examination getExamination(
            @PathVariable String examinationId,
            Authentication authentication) {

        return examinationService.findById(
                examinationId,
                ownerId(authentication)
        );
    }

    private String ownerId(Authentication authentication) {

        if (authentication == null ||
                !authentication.isAuthenticated()) {

            throw new ResponseStatusException(
                    HttpStatus.UNAUTHORIZED,
                    "Authentication required");
        }

        return accountService.accountIdForEmail(
                authentication.getName()
        );
    }
}
