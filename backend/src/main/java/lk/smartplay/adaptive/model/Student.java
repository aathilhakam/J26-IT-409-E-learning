
package lk.smartplay.adaptive.model;

import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

import com.fasterxml.jackson.annotation.JsonIgnore;

@Document("students")
public class Student {

    @Id
    private String id;

    private String name;
    private String indexNumber;
    private String grade;
    private String ownerId;
    private Instant createdAt;

    public Student() {
    }

    // Backward-compatible constructor for existing code and tests
    public Student(String name, String grade, String ownerId) {
        this(name, null, grade, ownerId);
    }

    // Constructor including teacher-assigned student index number
    public Student(String name, String indexNumber, String grade, String ownerId) {
        this.name = name;
        this.indexNumber = indexNumber;
        this.grade = grade;
        this.ownerId = ownerId;
        this.createdAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getName() {
        return name;
    }

    public String getIndexNumber() {
        return indexNumber;
    }

    public String getGrade() {
        return grade;
    }

    @JsonIgnore
    public String getOwnerId() {
        return ownerId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
