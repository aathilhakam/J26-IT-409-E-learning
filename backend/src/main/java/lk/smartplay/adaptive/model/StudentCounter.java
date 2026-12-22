package lk.smartplay.adaptive.model;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("counters")
public class StudentCounter {

    @Id
    private String id;

    private long sequence;

    public StudentCounter() {
    }

    public StudentCounter(String id, long sequence) {
        this.id = id;
        this.sequence = sequence;
    }

    public String getId() {
        return id;
    }

    public long getSequence() {
        return sequence;
    }

    public void setSequence(long sequence) {
        this.sequence = sequence;
    }
}