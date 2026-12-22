package lk.smartplay.adaptive.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.io.ByteArrayInputStream;
import java.lang.reflect.Field;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.List;

import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import lk.smartplay.adaptive.model.LearningRecommendation;
import lk.smartplay.adaptive.model.LearningRecord;
import lk.smartplay.adaptive.model.Student;

@ExtendWith(MockitoExtension.class)
class WeeklyReportServiceTest {
    private static final String OWNER_ID = "teacher-1";
    private static final ZoneId REPORT_ZONE = ZoneId.of("Asia/Colombo");

    @Mock
    private StudentService studentService;

    @Mock
    private RecommendationService recommendationService;

    @InjectMocks
    private WeeklyReportService reportService;

    @Test
    void workbookUsesSelectedWeekAndPreservesSourceScoresAndStudentOwnership() throws Exception {
        LocalDate weekStart = LocalDate.now(REPORT_ZONE).with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        Instant selectedDate = weekStart.plusDays(2).atTime(10, 30).atZone(REPORT_ZONE).toInstant();
        Instant previousDate = weekStart.minusDays(2).atTime(10, 30).atZone(REPORT_ZONE).toInstant();

        Student amaya = student("student-a", "Amaya Silva", "SP-001", "Grade 1");
        Student ben = student("student-b", "Ben Perera", "SP-002", "Grade 1");
        LearningRecord literacy = record("student-a", "Literacy", 4, 5, "Picture-word match", selectedDate);
        LearningRecord numeracy = record("student-a", "Numeracy", 3, 5, "Counting objects", selectedDate.plusSeconds(60));
        LearningRecord prior = record("student-a", "Literacy", 2, 5, "Prior week", previousDate);
        LearningRecommendation approved = recommendation("student-a", "Literacy", "Picture cards");
        approved.review(LearningRecommendation.Status.APPROVED, null, null, "Suitable for next lesson");
        LearningRecommendation older = recommendation("student-a", "Literacy", "Older suggestion");
        setField(older, "createdAt", previousDate);
        LearningRecommendation pending = recommendation("student-b", "Numeracy", "Count and build");

        when(studentService.findAll(OWNER_ID)).thenReturn(List.of(amaya, ben));
        when(studentService.findRecords("student-a", OWNER_ID)).thenReturn(List.of(literacy, numeracy, prior));
        when(studentService.findRecords("student-b", OWNER_ID)).thenReturn(List.of());
        when(recommendationService.findForStudent("student-a", OWNER_ID)).thenReturn(List.of(approved, older));
        when(recommendationService.findForStudent("student-b", OWNER_ID)).thenReturn(List.of(pending));

        byte[] bytes = reportService.generate(weekStart, REPORT_ZONE, OWNER_ID);

        try (XSSFWorkbook workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes))) {
            assertEquals(4, workbook.getNumberOfSheets());
            assertEquals("Weekly Overview", workbook.getSheetName(0));
            assertEquals("Student Performance", workbook.getSheetName(1));
            assertEquals("AI Recommendations", workbook.getSheetName(2));
            assertEquals("Learning Records", workbook.getSheetName(3));

            var overview = workbook.getSheet("Weekly Overview");
            assertEquals(2, overview.getRow(4).getCell(1).getNumericCellValue());
            assertEquals(1, overview.getRow(4).getCell(4).getNumericCellValue());
            assertEquals(2, overview.getRow(5).getCell(1).getNumericCellValue());
            assertEquals(0.7, overview.getRow(5).getCell(4).getNumericCellValue(), 0.0001);
            assertEquals(1, overview.getRow(6).getCell(1).getNumericCellValue());
            assertEquals(0.8, overview.getRow(10).getCell(2).getNumericCellValue(), 0.0001);

            var studentSheet = workbook.getSheet("Student Performance");
            assertEquals("SP-001", studentSheet.getRow(1).getCell(1).getStringCellValue());
            assertEquals(0.7, studentSheet.getRow(1).getCell(5).getNumericCellValue(), 0.0001);
            assertEquals(0.4, studentSheet.getRow(1).getCell(6).getNumericCellValue(), 0.0001);
            assertEquals(30, studentSheet.getRow(1).getCell(7).getNumericCellValue(), 0.0001);
            assertEquals("No weekly records", studentSheet.getRow(2).getCell(8).getStringCellValue());
            assertNull(blankOrNullValue(studentSheet.getRow(2).getCell(6)));

            var recommendations = workbook.getSheet("AI Recommendations");
            assertEquals("Amaya Silva", recommendations.getRow(1).getCell(0).getStringCellValue());
            assertEquals("APPROVED", recommendations.getRow(1).getCell(5).getStringCellValue());
            assertEquals("Suitable for next lesson", recommendations.getRow(1).getCell(6).getStringCellValue());
            assertEquals("Ben Perera", recommendations.getRow(2).getCell(0).getStringCellValue());
            assertEquals("PENDING", recommendations.getRow(2).getCell(5).getStringCellValue());
            assertEquals(1, recommendations.getPaneInformation().getHorizontalSplitPosition());
            assertEquals(2, recommendations.getLastRowNum());
            assertEquals(
                    org.apache.poi.ss.usermodel.FillPatternType.SOLID_FOREGROUND,
                    recommendations.getRow(1).getCell(5).getCellStyle().getFillPattern());
            assertTrue(recommendations.getRow(1).getCell(3).getCellStyle().getWrapText());

            var learningRecords = workbook.getSheet("Learning Records");
            Row exportedLiteracy = findRecordByArea(learningRecords, "Literacy");
            assertEquals(literacy.getScore(), exportedLiteracy.getCell(4).getNumericCellValue());
            assertEquals(literacy.getMaxScore(), exportedLiteracy.getCell(5).getNumericCellValue());
            assertEquals(
                    literacy.getScore() / literacy.getMaxScore(),
                    exportedLiteracy.getCell(6).getNumericCellValue(),
                    0.0001);
            assertEquals("Picture-word match", exportedLiteracy.getCell(7).getStringCellValue());
            assertNull(findRecordOrNull(learningRecords, "Prior week"));
        }

        verify(studentService).findAll(OWNER_ID);
        verify(studentService).findRecords("student-a", OWNER_ID);
        verify(studentService).findRecords("student-b", OWNER_ID);
        verify(recommendationService).findForStudent("student-a", OWNER_ID);
        verify(recommendationService).findForStudent("student-b", OWNER_ID);
    }

    private static Student student(String id, String name, String indexNumber, String grade) {
        Student student = mock(Student.class);
        when(student.getId()).thenReturn(id);
        when(student.getName()).thenReturn(name);
        when(student.getIndexNumber()).thenReturn(indexNumber);
        when(student.getGrade()).thenReturn(grade);
        return student;
    }

    private static LearningRecord record(
            String studentId,
            String domain,
            double score,
            double maximum,
            String notes,
            Instant assessedAt) throws Exception {
        LearningRecord record = new LearningRecord(studentId, domain, score, maximum, notes);
        setField(record, "assessedAt", assessedAt);
        return record;
    }

    private static LearningRecommendation recommendation(String studentId, String domain, String title) {
        return new LearningRecommendation(studentId, domain, title, "Description for " + title, "Based on records", 0.8);
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static Row findRecordByArea(org.apache.poi.ss.usermodel.Sheet sheet, String domain) {
        for (Row row : sheet) {
            Cell area = row.getCell(3);
            if (area != null && domain.equals(area.getStringCellValue())) return row;
        }
        throw new AssertionError("Could not find learning record for area: " + domain);
    }

    private static Row findRecordOrNull(org.apache.poi.ss.usermodel.Sheet sheet, String searchText) {
        for (Row row : sheet) {
            Cell notes = row.getCell(7);
            if (notes != null && searchText.equals(notes.getStringCellValue())) return row;
        }
        return null;
    }

    private static Object blankOrNullValue(Cell cell) {
        return cell == null || cell.getCellType() == org.apache.poi.ss.usermodel.CellType.BLANK
                ? null
                : cell.getStringCellValue();
    }
}
