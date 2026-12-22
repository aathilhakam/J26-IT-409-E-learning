package lk.smartplay.adaptive.service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;

import org.apache.poi.ss.usermodel.BorderStyle;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.DataFormat;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.Font;
import org.apache.poi.ss.usermodel.HorizontalAlignment;
import org.apache.poi.ss.usermodel.IndexedColors;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.VerticalAlignment;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.stereotype.Service;

import lk.smartplay.adaptive.model.LearningRecommendation;
import lk.smartplay.adaptive.model.LearningRecord;
import lk.smartplay.adaptive.model.Student;

@Service
public class WeeklyReportService {
    private static final String[] AREA_HEADERS = { "Learning area", "Records", "Average score" };
    private static final String[] STUDENT_HEADERS = {
            "Student name", "Student index number", "Grade", "Learning records",
            "Learning areas assessed", "Average score", "Previous-week average",
            "Change (percentage points)", "Support status"
    };
    private static final String[] RECOMMENDATION_HEADERS = {
            "Student name", "Learning area", "Recommendation title", "Activity description",
            "Generation date", "Teacher review status", "Teacher feedback or notes"
    };
    private static final String[] RECORD_HEADERS = {
            "Student name", "Student index number", "Assessment date", "Learning area",
            "Score obtained", "Maximum score", "Calculated percentage", "Teacher notes"
    };

    private final StudentService studentService;
    private final RecommendationService recommendationService;

    public WeeklyReportService(StudentService studentService, RecommendationService recommendationService) {
        this.studentService = studentService;
        this.recommendationService = recommendationService;
    }

    public byte[] generate(LocalDate weekStart, ZoneId timeZone, String ownerId) throws IOException {
        Instant start = weekStart.atStartOfDay(timeZone).toInstant();
        Instant end = weekStart.plusWeeks(1).atStartOfDay(timeZone).toInstant();
        Instant previousStart = weekStart.minusWeeks(1).atStartOfDay(timeZone).toInstant();

        List<StudentReport> studentReports = new ArrayList<>();
        List<ReportRecord> selectedRecords = new ArrayList<>();
        List<ReportRecommendation> selectedRecommendations = new ArrayList<>();
        List<LearningRecord> allWeekRecords = new ArrayList<>();

        List<Student> students = studentService.findAll(ownerId);
        for (Student student : students) {
            List<LearningRecord> studentRecords = studentService.findRecords(student.getId(), ownerId);
            List<LearningRecord> currentRecords = studentRecords.stream()
                    .filter(record -> isWithin(record.getAssessedAt(), start, end))
                    .toList();
            List<LearningRecord> previousRecords = studentRecords.stream()
                    .filter(record -> isWithin(record.getAssessedAt(), previousStart, start))
                    .toList();
            studentReports.add(new StudentReport(student, currentRecords, previousRecords));
            allWeekRecords.addAll(currentRecords);
            currentRecords.forEach(record -> selectedRecords.add(new ReportRecord(student, record)));

            recommendationService.findForStudent(student.getId(), ownerId).stream()
                    .filter(recommendation -> isWithin(recommendation.getCreatedAt(), start, end))
                    .forEach(recommendation ->
                            selectedRecommendations.add(new ReportRecommendation(student, recommendation)));
        }

        selectedRecords.sort(Comparator.comparing(
                (ReportRecord item) -> item.record().getAssessedAt(),
                Comparator.nullsLast(Comparator.naturalOrder())));
        selectedRecommendations.sort(Comparator.comparing(
                (ReportRecommendation item) -> item.recommendation().getCreatedAt(),
                Comparator.nullsLast(Comparator.naturalOrder())));

        try (Workbook workbook = new XSSFWorkbook(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            WorkbookStyles styles = new WorkbookStyles(workbook);
            writeOverview(workbook, styles, weekStart, timeZone, students.size(), studentReports,
                    allWeekRecords, selectedRecommendations);
            writeStudentPerformance(workbook, styles, studentReports);
            writeRecommendations(workbook, styles, selectedRecommendations, timeZone);
            writeLearningRecords(workbook, styles, selectedRecords, timeZone);
            workbook.write(output);
            return output.toByteArray();
        }
    }

    private static boolean isWithin(Instant value, Instant start, Instant end) {
        return value != null && !value.isBefore(start) && value.isBefore(end);
    }

    private static void writeOverview(
            Workbook workbook,
            WorkbookStyles styles,
            LocalDate weekStart,
            ZoneId timeZone,
            int totalStudents,
            List<StudentReport> studentReports,
            List<LearningRecord> records,
            List<ReportRecommendation> recommendations) {
        Sheet sheet = workbook.createSheet("Weekly Overview");
        createTitle(sheet, "SmartPlay | Weekly Learning Review", 5, styles.title);
        Row dateRow = sheet.createRow(1);
        setCell(dateRow, 0, "Reporting week starts", styles.label);
        setCell(dateRow, 1, weekStart, styles.dateValue);
        setCell(dateRow, 3, "Reporting week ends", styles.label);
        setCell(dateRow, 4, weekStart.plusDays(6), styles.dateValue);
        Row zoneRow = sheet.createRow(2);
        setCell(zoneRow, 0, "Report timezone", styles.label);
        setCell(zoneRow, 1, timeZone.getId(), styles.body);

        long activeLearners = studentReports.stream().filter(report -> !report.currentRecords().isEmpty()).count();
        Double weeklyAverage = average(records);
        long pending = recommendations.stream()
                .filter(item -> item.recommendation().getStatus() == LearningRecommendation.Status.PENDING)
                .count();

        addMetricPair(sheet, 4, 0, "Total students enrolled", totalStudents, styles);
        addMetricPair(sheet, 4, 3, "Active learners", activeLearners, styles);
        addMetricPair(sheet, 5, 0, "Learning records", records.size(), styles);
        addMetricPair(sheet, 5, 3, "Weekly average score", weeklyAverage, styles);
        addMetricPair(sheet, 6, 0, "Pending recommendations", pending, styles);

        Row areaTitle = sheet.createRow(8);
        setCell(areaTitle, 0, "Learning-area performance", styles.sectionTitle);
        sheet.addMergedRegion(new CellRangeAddress(8, 8, 0, 2));
        Row header = sheet.createRow(9);
        writeHeaders(header, AREA_HEADERS, styles.tableHeader);

        Map<String, List<LearningRecord>> byArea = new LinkedHashMap<>();
        records.stream()
                .sorted(Comparator.comparing(LearningRecord::getDomain, Comparator.nullsLast(String::compareToIgnoreCase)))
                .forEach(record -> byArea.computeIfAbsent(record.getDomain(), ignored -> new ArrayList<>()).add(record));
        int rowIndex = 10;
        for (Map.Entry<String, List<LearningRecord>> entry : byArea.entrySet()) {
            Row row = sheet.createRow(rowIndex++);
            CellStyle body = styles.rowStyle(rowIndex % 2 == 0);
            setCell(row, 0, entry.getKey(), body);
            setCell(row, 1, entry.getValue().size(), body);
            Double areaAverage = average(entry.getValue());
            setCell(row, 2, areaAverage == null ? null : areaAverage / 100.0,
                    styles.percentageStyle(rowIndex % 2 == 0));
        }
        if (rowIndex == 10) {
            Row empty = sheet.createRow(rowIndex);
            setCell(empty, 0, "No learning records in this reporting week", styles.rowStyle(false));
        }
        sheet.createFreezePane(0, 10);
        finishSheet(sheet, 3, 42);
    }

    private static void writeStudentPerformance(
            Workbook workbook,
            WorkbookStyles styles,
            List<StudentReport> reports) {
        Sheet sheet = workbook.createSheet("Student Performance");
        Row header = sheet.createRow(0);
        writeHeaders(header, STUDENT_HEADERS, styles.tableHeader);
        int rowIndex = 1;
        for (StudentReport report : reports) {
            Row row = sheet.createRow(rowIndex);
            boolean alternate = rowIndex % 2 == 0;
            CellStyle body = styles.rowStyle(alternate);
            setCell(row, 0, report.student().getName(), body);
            setCell(row, 1, report.student().getIndexNumber(), body);
            setCell(row, 2, report.student().getGrade(), body);
            setCell(row, 3, report.currentRecords().size(), body);
            TreeSet<String> areas = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
            report.currentRecords().stream().map(LearningRecord::getDomain).filter(value -> value != null).forEach(areas::add);
            setCell(row, 4, String.join(", ", areas), body);
            Double currentAverage = average(report.currentRecords());
            setCell(row, 5, currentAverage == null ? null : currentAverage / 100.0,
                    styles.percentageStyle(alternate));
            Double previousAverage = average(report.previousRecords());
            setCell(row, 6, previousAverage == null ? null : previousAverage / 100.0,
                    styles.percentageStyle(alternate));
            Double change = currentAverage == null || previousAverage == null
                    ? null
                    : currentAverage - previousAverage;
            setCell(row, 7, change, styles.numberStyle(alternate));
            String supportStatus = currentAverage == null
                    ? "No weekly records"
                    : currentAverage < 60 ? "Needs support" : "No additional support flagged";
            setCell(row, 8, supportStatus, styles.supportStyle(supportStatus));
            rowIndex++;
        }
        if (reports.isEmpty()) {
            Row empty = sheet.createRow(1);
            setCell(empty, 0, "No students are enrolled", styles.rowStyle(false));
        }
        sheet.createFreezePane(0, 1);
        if (rowIndex > 1) sheet.setAutoFilter(new CellRangeAddress(0, rowIndex - 1, 0, STUDENT_HEADERS.length - 1));
        finishSheet(sheet, STUDENT_HEADERS.length, 48);
    }

    private static void writeRecommendations(
            Workbook workbook,
            WorkbookStyles styles,
            List<ReportRecommendation> recommendations,
            ZoneId timeZone) {
        Sheet sheet = workbook.createSheet("AI Recommendations");
        Row header = sheet.createRow(0);
        writeHeaders(header, RECOMMENDATION_HEADERS, styles.tableHeader);
        int rowIndex = 1;
        for (ReportRecommendation item : recommendations) {
            LearningRecommendation recommendation = item.recommendation();
            Row row = sheet.createRow(rowIndex);
            boolean alternate = rowIndex % 2 == 0;
            CellStyle body = styles.rowStyle(alternate);
            setCell(row, 0, item.student().getName(), body);
            setCell(row, 1, recommendation.getDomain(), body);
            setCell(row, 2, recommendation.getActivityTitle(), body);
            setCell(row, 3, recommendation.getDescription(), body);
            setCell(row, 4, localDateTime(recommendation.getCreatedAt(), timeZone), styles.dateTimeStyle(alternate));
            String status = recommendation.getStatus() == null ? "" : recommendation.getStatus().name();
            setCell(row, 5, status, styles.statusStyle(status));
            setCell(row, 6, recommendation.getTeacherFeedback(), body);
            row.setHeightInPoints(wrappedHeight(recommendation.getDescription(), recommendation.getTeacherFeedback()));
            rowIndex++;
        }
        if (recommendations.isEmpty()) {
            Row empty = sheet.createRow(1);
            setCell(empty, 0, "No recommendations were generated in this reporting week", styles.rowStyle(false));
        }
        sheet.createFreezePane(0, 1);
        if (rowIndex > 1) sheet.setAutoFilter(new CellRangeAddress(0, rowIndex - 1, 0, RECOMMENDATION_HEADERS.length - 1));
        finishSheet(sheet, RECOMMENDATION_HEADERS.length, 48);
        sheet.setColumnWidth(3, 68 * 256);
        sheet.setColumnWidth(6, 48 * 256);
    }

    private static void writeLearningRecords(
            Workbook workbook,
            WorkbookStyles styles,
            List<ReportRecord> records,
            ZoneId timeZone) {
        Sheet sheet = workbook.createSheet("Learning Records");
        Row header = sheet.createRow(0);
        writeHeaders(header, RECORD_HEADERS, styles.tableHeader);
        int rowIndex = 1;
        for (ReportRecord item : records) {
            LearningRecord record = item.record();
            Row row = sheet.createRow(rowIndex);
            boolean alternate = rowIndex % 2 == 0;
            CellStyle body = styles.rowStyle(alternate);
            setCell(row, 0, item.student().getName(), body);
            setCell(row, 1, item.student().getIndexNumber(), body);
            setCell(row, 2, localDateTime(record.getAssessedAt(), timeZone), styles.dateTimeStyle(alternate));
            setCell(row, 3, record.getDomain(), body);
            setCell(row, 4, record.getScore(), styles.numberStyle(alternate));
            setCell(row, 5, record.getMaxScore(), styles.numberStyle(alternate));
            setCell(row, 6, StudentService.percentage(record) / 100.0, styles.percentageStyle(alternate));
            setCell(row, 7, record.getNotes(), body);
            row.setHeightInPoints(wrappedHeight(record.getNotes()));
            rowIndex++;
        }
        if (records.isEmpty()) {
            Row empty = sheet.createRow(1);
            setCell(empty, 0, "No learning records were assessed in this reporting week", styles.rowStyle(false));
        }
        sheet.createFreezePane(0, 1);
        if (rowIndex > 1) sheet.setAutoFilter(new CellRangeAddress(0, rowIndex - 1, 0, RECORD_HEADERS.length - 1));
        finishSheet(sheet, RECORD_HEADERS.length, 48);
        sheet.setColumnWidth(7, 52 * 256);
    }

    private static void addMetricPair(Sheet sheet, int rowIndex, int columnIndex, String label, Number value, WorkbookStyles styles) {
        Row row = sheet.getRow(rowIndex);
        if (row == null) row = sheet.createRow(rowIndex);
        setCell(row, columnIndex, label, styles.label);
        Cell valueCell = setCell(row, columnIndex + 1, "", styles.metric);
        if (value != null) {
            if (value instanceof Double doubleValue) {
                valueCell.setCellValue(doubleValue / 100.0);
                valueCell.setCellStyle(styles.metricPercentage);
            } else {
                valueCell.setCellValue(value.doubleValue());
            }
        }
    }

    private static void createTitle(Sheet sheet, String text, int lastColumn, CellStyle style) {
        Row row = sheet.createRow(0);
        for (int column = 0; column <= lastColumn; column++) {
            Cell cell = row.createCell(column);
            cell.setCellStyle(style);
            if (column == 0) cell.setCellValue(text);
        }
        row.setHeightInPoints(32);
        sheet.addMergedRegion(new CellRangeAddress(0, 0, 0, lastColumn));
    }

    private static void writeHeaders(Row row, String[] headers, CellStyle style) {
        for (int column = 0; column < headers.length; column++) setCell(row, column, headers[column], style);
        row.setHeightInPoints(30);
    }

    private static Cell setCell(Row row, int column, Object value, CellStyle style) {
        Cell cell = row.createCell(column);
        cell.setCellStyle(style);
        if (value == null) return cell;
        if (value instanceof String text) cell.setCellValue(text);
        else if (value instanceof Integer number) cell.setCellValue(number);
        else if (value instanceof Long number) cell.setCellValue(number.doubleValue());
        else if (value instanceof Double number) cell.setCellValue(number);
        else if (value instanceof LocalDate date) cell.setCellValue(date);
        else if (value instanceof LocalDateTime dateTime) cell.setCellValue(dateTime);
        else cell.setCellValue(value.toString());
        return cell;
    }

    private static Double average(List<LearningRecord> records) {
        return records.isEmpty()
                ? null
                : records.stream().mapToDouble(StudentService::percentage).average().orElse(0);
    }

    private static LocalDateTime localDateTime(Instant instant, ZoneId timeZone) {
        return instant == null ? null : LocalDateTime.ofInstant(instant, timeZone);
    }

    private static float wrappedHeight(String... values) {
        int lines = 1;
        for (String value : values) {
            if (value != null) lines = Math.max(lines, (int) Math.ceil(value.length() / 68.0));
        }
        return Math.min(180, Math.max(30, lines * 15));
    }

    private static void finishSheet(Sheet sheet, int columnCount, int maximumWidth) {
        sheet.setDisplayGridlines(false);
        sheet.getPrintSetup().setLandscape(true);
        sheet.getPrintSetup().setFitWidth((short) 1);
        sheet.getPrintSetup().setFitHeight((short) 0);
        sheet.setFitToPage(true);
        for (int column = 0; column < columnCount; column++) {
            sheet.autoSizeColumn(column);
            sheet.setColumnWidth(column, Math.min(sheet.getColumnWidth(column) + 2 * 256, maximumWidth * 256));
        }
    }

    private record StudentReport(Student student, List<LearningRecord> currentRecords, List<LearningRecord> previousRecords) {
    }

    private record ReportRecommendation(Student student, LearningRecommendation recommendation) {
    }

    private record ReportRecord(Student student, LearningRecord record) {
    }

    private static final class WorkbookStyles {
        private final CellStyle title;
        private final CellStyle label;
        private final CellStyle body;
        private final CellStyle alternate;
        private final CellStyle metric;
        private final CellStyle metricPercentage;
        private final CellStyle tableHeader;
        private final CellStyle sectionTitle;
        private final CellStyle dateValue;
        private final CellStyle dateBody;
        private final CellStyle alternateDateBody;
        private final CellStyle percentageBody;
        private final CellStyle alternatePercentageBody;
        private final CellStyle numberBody;
        private final CellStyle alternateNumberBody;
        private final CellStyle pendingStatus;
        private final CellStyle approvedStatus;
        private final CellStyle rejectedStatus;
        private final CellStyle supportStatus;

        private WorkbookStyles(Workbook workbook) {
            DataFormat dataFormat = workbook.createDataFormat();
            Font titleFont = workbook.createFont();
            titleFont.setBold(true);
            titleFont.setFontHeightInPoints((short) 18);
            titleFont.setColor(IndexedColors.WHITE.getIndex());
            title = workbook.createCellStyle();
            title.setFont(titleFont);
            title.setFillForegroundColor(IndexedColors.DARK_BLUE.getIndex());
            title.setFillPattern(FillPatternType.SOLID_FOREGROUND);
            title.setVerticalAlignment(VerticalAlignment.CENTER);

            Font headerFont = workbook.createFont();
            headerFont.setBold(true);
            headerFont.setColor(IndexedColors.WHITE.getIndex());
            tableHeader = workbook.createCellStyle();
            tableHeader.setFont(headerFont);
            tableHeader.setFillForegroundColor(IndexedColors.DARK_BLUE.getIndex());
            tableHeader.setFillPattern(FillPatternType.SOLID_FOREGROUND);
            tableHeader.setAlignment(HorizontalAlignment.LEFT);
            tableHeader.setVerticalAlignment(VerticalAlignment.CENTER);
            tableHeader.setWrapText(true);
            addBorders(tableHeader);

            Font boldFont = workbook.createFont();
            boldFont.setBold(true);
            label = baseStyle(workbook, false);
            label.setFont(boldFont);
            label.setFillForegroundColor(IndexedColors.LIGHT_CORNFLOWER_BLUE.getIndex());
            label.setFillPattern(FillPatternType.SOLID_FOREGROUND);

            body = baseStyle(workbook, false);
            alternate = baseStyle(workbook, true);
            metric = baseStyle(workbook, true);
            Font metricFont = workbook.createFont();
            metricFont.setBold(true);
            metricFont.setFontHeightInPoints((short) 13);
            metric.setFont(metricFont);
            metricPercentage = workbook.createCellStyle();
            metricPercentage.cloneStyleFrom(metric);
            metricPercentage.setDataFormat(dataFormat.getFormat("0.0%"));
            sectionTitle = workbook.createCellStyle();
            sectionTitle.cloneStyleFrom(label);
            sectionTitle.setFont(boldFont);
            dateValue = baseStyle(workbook, false);
            dateValue.setDataFormat(dataFormat.getFormat("dd mmm yyyy"));
            dateBody = baseStyle(workbook, false);
            dateBody.setDataFormat(dataFormat.getFormat("dd mmm yyyy hh:mm"));
            alternateDateBody = baseStyle(workbook, true);
            alternateDateBody.setDataFormat(dataFormat.getFormat("dd mmm yyyy hh:mm"));
            percentageBody = baseStyle(workbook, false);
            percentageBody.setDataFormat(dataFormat.getFormat("0.0%"));
            alternatePercentageBody = baseStyle(workbook, true);
            alternatePercentageBody.setDataFormat(dataFormat.getFormat("0.0%"));
            numberBody = baseStyle(workbook, false);
            numberBody.setDataFormat(dataFormat.getFormat("0.0"));
            alternateNumberBody = baseStyle(workbook, true);
            alternateNumberBody.setDataFormat(dataFormat.getFormat("0.0"));
            pendingStatus = statusStyle(workbook, IndexedColors.LIGHT_YELLOW, IndexedColors.DARK_YELLOW);
            approvedStatus = statusStyle(workbook, IndexedColors.LIGHT_GREEN, IndexedColors.DARK_GREEN);
            rejectedStatus = statusStyle(workbook, IndexedColors.ROSE, IndexedColors.DARK_RED);
            supportStatus = statusStyle(workbook, IndexedColors.ROSE, IndexedColors.DARK_RED);
        }

        private CellStyle rowStyle(boolean isAlternate) {
            return isAlternate ? alternate : body;
        }

        private CellStyle percentageStyle(boolean isAlternate) {
            return isAlternate ? alternatePercentageBody : percentageBody;
        }

        private CellStyle dateTimeStyle(boolean isAlternate) {
            return isAlternate ? alternateDateBody : dateBody;
        }

        private CellStyle numberStyle(boolean isAlternate) {
            return isAlternate ? alternateNumberBody : numberBody;
        }

        private CellStyle statusStyle(String status) {
            return switch (status) {
                case "APPROVED" -> approvedStatus;
                case "REJECTED" -> rejectedStatus;
                case "PENDING" -> pendingStatus;
                default -> body;
            };
        }

        private CellStyle supportStyle(String status) {
            return "Needs support".equals(status) ? supportStatus : body;
        }

        private static CellStyle baseStyle(Workbook workbook, boolean alternate) {
            CellStyle style = workbook.createCellStyle();
            style.setFillForegroundColor(alternate ? IndexedColors.PALE_BLUE.getIndex() : IndexedColors.WHITE.getIndex());
            style.setFillPattern(FillPatternType.SOLID_FOREGROUND);
            style.setVerticalAlignment(VerticalAlignment.CENTER);
            style.setWrapText(true);
            addBorders(style);
            return style;
        }

        private static CellStyle statusStyle(Workbook workbook, IndexedColors fill, IndexedColors foreground) {
            CellStyle style = baseStyle(workbook, false);
            Font font = workbook.createFont();
            font.setBold(true);
            font.setColor(foreground.getIndex());
            style.setFont(font);
            style.setFillForegroundColor(fill.getIndex());
            style.setFillPattern(FillPatternType.SOLID_FOREGROUND);
            return style;
        }

        private static void addBorders(CellStyle style) {
            style.setBorderTop(BorderStyle.THIN);
            style.setBorderBottom(BorderStyle.THIN);
            style.setBorderLeft(BorderStyle.THIN);
            style.setBorderRight(BorderStyle.THIN);
            style.setTopBorderColor(IndexedColors.GREY_25_PERCENT.getIndex());
            style.setBottomBorderColor(IndexedColors.GREY_25_PERCENT.getIndex());
            style.setLeftBorderColor(IndexedColors.GREY_25_PERCENT.getIndex());
            style.setRightBorderColor(IndexedColors.GREY_25_PERCENT.getIndex());
        }
    }
}
