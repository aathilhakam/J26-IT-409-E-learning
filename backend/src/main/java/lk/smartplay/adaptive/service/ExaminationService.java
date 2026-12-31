package lk.smartplay.adaptive.service;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import lk.smartplay.adaptive.dto.CreateExaminationRequest;
import lk.smartplay.adaptive.model.Examination;
import lk.smartplay.adaptive.repository.ExaminationRepository;

@Service
public class ExaminationService {

    private final ExaminationRepository examinationRepository;

    public ExaminationService(
            ExaminationRepository examinationRepository) {

        this.examinationRepository = examinationRepository;
    }

    public Examination create(
            CreateExaminationRequest request,
            String ownerId) {

        if (request == null) {
            throw badRequest("Examination details are required");
        }

        if (request.title() == null ||
                request.title().isBlank()) {

            throw badRequest("Examination title is required");
        }

        if (request.subject() == null ||
                request.subject().isBlank()) {

            throw badRequest("Subject is required");
        }

        if (request.questions() == null ||
                request.questions().isEmpty() ||
                request.questions().size() > 100) {

            throw badRequest(
                    "An examination must contain 1 to 100 questions");
        }

        List<Examination.Question> questions = new ArrayList<>();
        Set<Integer> usedNumbers = new HashSet<>();

        for (var question : request.questions()) {

            if (question == null) {
                throw badRequest("Question details are required");
            }

            Integer number = question.questionNumber();

            if (number == null || number < 1 ||
                    number > request.questions().size() ||
                    !usedNumbers.add(number)) {

                throw badRequest(
                        "Question numbers must be unique and sequential");
            }

            String option = question.correctOption() == null
                    ? ""
                    : question.correctOption()
                            .trim()
                            .toUpperCase(Locale.ROOT);

            if (!Set.of("A", "B", "C", "D").contains(option)) {

                throw badRequest(
                        "Correct option must be A, B, C or D");
            }

            Double marks = question.marks();

            if (marks == null ||
                    !Double.isFinite(marks) ||
                    marks <= 0) {

                throw badRequest(
                        "Question marks must be a positive number");
            }

            questions.add(
                    new Examination.Question(
                            number, option, marks));
        }

        questions.sort(
                java.util.Comparator.comparingInt(
                        Examination.Question::getQuestionNumber));

        Examination examination = new Examination(
                ownerId,
                request.title().trim(),
                request.subject().trim(),
                questions,
                request.questionPaperAssetId(),
                request.questionPaperFileName()
        );

        return examinationRepository.save(examination);
    }

    public List<Examination> findAll(String ownerId) {

        return examinationRepository
                .findByOwnerIdOrderByCreatedAtDesc(ownerId);
    }

    public Examination findById(
            String examinationId,
            String ownerId) {

        return examinationRepository
                .findByIdAndOwnerId(examinationId, ownerId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "Examination not found"));
    }

    private ResponseStatusException badRequest(String message) {

        return new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                message);
    }
}
