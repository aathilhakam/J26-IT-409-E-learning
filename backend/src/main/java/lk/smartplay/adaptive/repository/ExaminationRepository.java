package lk.smartplay.adaptive.repository;

import java.util.List;
import java.util.Optional;

import org.springframework.data.mongodb.repository.MongoRepository;

import lk.smartplay.adaptive.model.Examination;

public interface ExaminationRepository
        extends MongoRepository<Examination, String> {

    Optional<Examination> findByIdAndOwnerId(
            String id,
            String ownerId
    );

    List<Examination> findByOwnerIdOrderByCreatedAtDesc(
            String ownerId
    );
}