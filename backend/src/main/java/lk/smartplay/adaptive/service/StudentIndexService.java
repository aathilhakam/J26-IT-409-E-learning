
package lk.smartplay.adaptive.service;

import java.util.Locale;

import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Service;

import lk.smartplay.adaptive.model.StudentCounter;

@Service
public class StudentIndexService {

    private static final String COUNTER_ID = "student_index";
    private static final String INDEX_PREFIX = "SP-";

    private final MongoTemplate mongoTemplate;

    public StudentIndexService(MongoTemplate mongoTemplate) {
        this.mongoTemplate = mongoTemplate;
    }

    /**
     * Generates the next unique student index number.
     * Uses MongoDB atomic increment to prevent duplicate allocations.
     */
    public String generateNextIndex() {

        Query query = new Query(
            Criteria.where("_id").is(COUNTER_ID)
        );

        Update update = new Update()
            .inc("sequence", 1);

        FindAndModifyOptions options = FindAndModifyOptions.options()
            .upsert(true)
            .returnNew(true);

        StudentCounter counter = mongoTemplate.findAndModify(
            query,
            update,
            options,
            StudentCounter.class
        );

        if (counter == null) {
            throw new IllegalStateException(
                "Unable to generate student index number."
            );
        }

        return formatIndex(counter.getSequence());
    }

    /**
     * Gets the next expected index number for display.
     * Does not increment or reserve the counter.
     */
    public String getNextIndexPreview() {

        StudentCounter counter = mongoTemplate.findById(
            COUNTER_ID,
            StudentCounter.class
        );

        long nextNumber = counter == null
            ? 1
            : counter.getSequence() + 1;

        return formatIndex(nextNumber);
    }

    /**
     * Formats index numbers consistently.
     * Examples: SP-001, SP-002, SP-023, SP-1000.
     */
    private String formatIndex(long number) {

        if (number <= 0) {
            throw new IllegalArgumentException(
                "Student index sequence must be positive."
            );
        }

        return INDEX_PREFIX + String.format(
            Locale.ROOT,
            "%03d",
            number
        );
    }
}
