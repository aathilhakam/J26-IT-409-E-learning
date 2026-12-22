
package lk.smartplay.adaptive.service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import lk.smartplay.adaptive.dto.CreateLearningRecordRequest;
import lk.smartplay.adaptive.dto.CreateStudentRequest;
import lk.smartplay.adaptive.dto.DomainProgress;
import lk.smartplay.adaptive.dto.StudentProfileResponse;

import lk.smartplay.adaptive.model.LearningRecord;
import lk.smartplay.adaptive.model.Student;

import lk.smartplay.adaptive.repository.StudentRepository;
import lk.smartplay.adaptive.repository.LearningRecordRepository;
import lk.smartplay.adaptive.repository.LearningRecommendationRepository;

@Service
public class StudentService {

    private final StudentRepository studentRepository;
    private final LearningRecordRepository recordRepository;
    private final LearningRecommendationRepository recommendationRepository;
    private final StudentIndexService studentIndexService;

    public StudentService(
            StudentRepository studentRepository,
            LearningRecordRepository recordRepository,
            LearningRecommendationRepository recommendationRepository,
            StudentIndexService studentIndexService) {

        this.studentRepository = studentRepository;
        this.recordRepository = recordRepository;
        this.recommendationRepository = recommendationRepository;
        this.studentIndexService = studentIndexService;
    }

    // Get all students belonging to the authenticated teacher
    public List<Student> findAll(String ownerId) {

        return studentRepository.findByOwnerId(ownerId).stream()
                .sorted(Comparator.comparing(
                        Student::getCreatedAt,
                        Comparator.nullsLast(Comparator.reverseOrder())
                ))
                .toList();
    }

    // Find a student belonging to the authenticated teacher
    public Student findById(String id, String ownerId) {

        return studentRepository.findByIdAndOwnerId(id, ownerId)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND,
                        "Student not found"
                ));
    }

    // Automatically generate unique index and assign Grade 1
    public Student create(
            CreateStudentRequest request,
            String ownerId) {

        String name = request.name().trim();

        if (name.isBlank()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Student name is required"
            );
        }

        // Generate the next permanent student index
        String indexNumber = studentIndexService.generateNextIndex();

        Student student = new Student(
                name,
                indexNumber,
                "Grade 1",
                ownerId
        );

        return studentRepository.save(student);
    }

    // Preview the next expected student index
    public String getNextStudentIndexPreview() {

        return studentIndexService.getNextIndexPreview();
    }

    // Delete student and all associated learning data
    public void deleteStudent(
            String studentId,
            String ownerId) {

        // Step 1: Verify student ownership
        Student student = findById(studentId, ownerId);

        // Step 2: Delete associated recommendations
        recommendationRepository.deleteByStudentId(studentId);

        // Step 3: Delete associated learning records
        recordRepository.deleteByStudentId(studentId);

        // Step 4: Delete student profile
        studentRepository.delete(student);

        // IMPORTANT:
        // Never reset or decrease the student index counter.
        // Deleted student index numbers remain permanently retired.
    }

    // Get student learning records
    public List<LearningRecord> findRecords(
            String studentId,
            String ownerId) {

        findById(studentId, ownerId);

        return recordRepository
                .findByStudentIdOrderByAssessedAtDesc(studentId);
    }

    // Add a learning record
    public LearningRecord addRecord(
            String studentId,
            CreateLearningRecordRequest request,
            String ownerId) {

        findById(studentId, ownerId);

        if (request.score() > request.maxScore()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Score cannot exceed the maximum score"
            );
        }

        return recordRepository.save(new LearningRecord(
                studentId,
                request.domain().trim(),
                request.score(),
                request.maxScore(),
                request.notes() == null
                        ? ""
                        : request.notes().trim()
        ));
    }

    // Generate student profile and learning progress
    public StudentProfileResponse profile(
            String studentId,
            String ownerId) {

        Student student = findById(studentId, ownerId);

        List<LearningRecord> records =
                recordRepository.findByStudentIdOrderByAssessedAtDesc(
                        studentId
                );

        Map<String, List<LearningRecord>> byDomain =
                new LinkedHashMap<>();

        for (LearningRecord record : records) {

            byDomain.computeIfAbsent(
                    record.getDomain(),
                    ignored -> new ArrayList<>()
            ).add(record);
        }

        List<DomainProgress> areas = byDomain.entrySet().stream()
                .map(entry -> summarize(
                        entry.getKey(),
                        entry.getValue()
                ))
                .sorted(Comparator.comparingDouble(
                        DomainProgress::averagePercentage
                ))
                .toList();

        double overallAverage = records.stream()
                .mapToDouble(StudentService::percentage)
                .average()
                .orElse(0);

        return new StudentProfileResponse(
                student,
                round(overallAverage),
                records.size(),
                areas
        );
    }

    // Summarize individual learning areas
    private static DomainProgress summarize(
            String domain,
            List<LearningRecord> newestFirst) {

        double average = newestFirst.stream()
                .mapToDouble(StudentService::percentage)
                .average()
                .orElse(0);

        String progress = "Starting";

        if (newestFirst.size() >= 2) {

            double newest = percentage(newestFirst.get(0));

            double oldest = percentage(
                    newestFirst.get(newestFirst.size() - 1)
            );

            progress = newest - oldest > 5
                    ? "Improving"
                    : oldest - newest > 5
                            ? "Needs attention"
                            : "Steady";
        }

        String level = average >= 75
                ? "Strength"
                : average < 60
                        ? "Needs support"
                        : "Developing";

        return new DomainProgress(
                domain,
                round(average),
                newestFirst.size(),
                progress,
                level
        );
    }

    // Calculate assessment percentage
    public static double percentage(LearningRecord record) {

        return record.getScore() * 100 / record.getMaxScore();
    }

    // Round percentage to one decimal place
    private static double round(double value) {

        return Math.round(value * 10.0) / 10.0;
    }
}
