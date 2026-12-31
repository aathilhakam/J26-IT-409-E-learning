package lk.smartplay.adaptive.service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.MediaType;
import org.springframework.http.MediaTypeFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.MultiValueMap;
import org.springframework.http.client.MultipartBodyBuilder;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

@Service
public class OmrClient {
    private static final Logger log = LoggerFactory.getLogger(OmrClient.class);
    public record ScanResult(List<String> answers, String studentIndexNumber, double confidence, String message) {}
    private final RestClient client;
    private final ObjectMapper objectMapper;

    public OmrClient(@Value("${smartplay.omr.url:http://localhost:8090}") String baseUrl, ObjectMapper objectMapper) {
        this.client = RestClient.builder().baseUrl(baseUrl).build();
        this.objectMapper = objectMapper;
    }

    public ScanResult scanKey(MultipartFile file) {
        return scanUpload("/scan/key", file);
    }

    public ScanResult scanStudent(Path file) {
        try {
            String filename = file.getFileName().toString();
            byte[] bytes = Files.readAllBytes(file);
            ByteArrayResource resource = new ByteArrayResource(bytes) {
                @Override public String getFilename() { return filename; }
            };
            MediaType contentType = MediaTypeFactory.getMediaType(filename)
                    .orElse(MediaType.APPLICATION_PDF);
            var parts = new MultipartBodyBuilder();
            parts.part("file", resource)
                    .filename(filename)
                    .contentType(contentType);
            return post("/scan/student", parts.build());
        } catch (IOException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read uploaded student paper", ex);
        }
    }

    private ScanResult scanUpload(String endpoint, MultipartFile file) {
        try {
            byte[] bytes = file.getBytes();
            ByteArrayResource resource = new ByteArrayResource(bytes) {
                @Override public String getFilename() { return file.getOriginalFilename(); }
            };
            var parts = new MultipartBodyBuilder();
            parts.part("file", resource)
                    .filename(file.getOriginalFilename())
                    .contentType(MediaType.APPLICATION_PDF);
            return post(endpoint, parts.build());
        } catch (IOException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read uploaded paper", ex);
        }
    }

    private ScanResult post(String endpoint, MultiValueMap<String, ?> parts) {
        try {
            ScanResult result = client.post().uri(endpoint)
                    .contentType(MediaType.MULTIPART_FORM_DATA)
                    .body(parts).retrieve().body(ScanResult.class);
            if (result == null) throw new IllegalStateException("OMR service returned no scan result");
            return result;
        } catch (RestClientResponseException ex) {
            String detail = ex.getResponseBodyAsString();
            try {
                var response = objectMapper.readTree(detail);
                var upstreamDetail = response.path("detail");
                if (!upstreamDetail.isMissingNode() && !upstreamDetail.isNull()) {
                    // FastAPI validation errors return an array of objects. asText() on an
                    // array returns an empty string, which hid the useful 422 explanation.
                    detail = upstreamDetail.isTextual()
                            ? upstreamDetail.asText()
                            : objectMapper.writeValueAsString(upstreamDetail);
                }
            } catch (Exception ignored) {
                // Keep the raw upstream body when it is not JSON.
            }
            log.warn("OMR rejected the uploaded paper ({}): {}", ex.getStatusCode(), detail);
            throw new ResponseStatusException(ex.getStatusCode(), "Paper scan failed: " + detail, ex);
        } catch (ResourceAccessException ex) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "The paper scanning service is unavailable. Start the SmartPlay OMR service and retry.", ex);
        } catch (RestClientException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                    "Could not communicate with the paper scanning service.", ex);
        }
    }
}
