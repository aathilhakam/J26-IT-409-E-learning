package lk.smartplay.adaptive.controller;

import java.io.IOException;
import java.time.DateTimeException;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

import lk.smartplay.adaptive.service.TeacherAccountService;
import lk.smartplay.adaptive.service.WeeklyReportService;

@RestController
@RequestMapping("/api/reports")
public class WeeklyReportController {
    private static final String XLSX_MEDIA_TYPE =
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    private final WeeklyReportService reportService;
    private final TeacherAccountService accountService;

    public WeeklyReportController(WeeklyReportService reportService, TeacherAccountService accountService) {
        this.reportService = reportService;
        this.accountService = accountService;
    }

    @GetMapping(value = "/weekly-review", produces = XLSX_MEDIA_TYPE)
    public ResponseEntity<byte[]> downloadWeeklyReview(
            @RequestParam LocalDate weekStart,
            @RequestParam String timeZone,
            Authentication authentication) throws IOException {
        if (weekStart.getDayOfWeek() != DayOfWeek.MONDAY) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The reporting week must start on a Monday");
        }
        ZoneId zone;
        try {
            zone = ZoneId.of(timeZone);
        } catch (DateTimeException exception) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A valid reporting timezone is required");
        }
        String ownerId = accountService.accountIdForEmail(authentication.getName());
        byte[] report = reportService.generate(weekStart, zone, ownerId);
        String filename = "smartplay-weekly-review-" + weekStart + ".xlsx";
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(XLSX_MEDIA_TYPE))
                .contentLength(report.length)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
                .body(report);
    }
}
