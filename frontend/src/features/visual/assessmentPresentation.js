import { useEffect, useState } from "react";
import { api } from "../../services/api";

export const assessmentDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });

export function useAssessmentArtwork(studentId, assessmentId, file) {
  const [image, setImage] = useState(null);

  useEffect(() => {
    setImage(null);
    if (!assessmentId) return;
    let active = true;
    let url;
    const load = file ? Promise.resolve(file) : api.visualArtwork(studentId, assessmentId);
    load.then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setImage({ studentId, assessmentId, file, url });
    }).catch(() => {
      if (active) setImage({ studentId, assessmentId, file, error: "The stored artwork could not be loaded." });
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [studentId, assessmentId, file]);

  return image && image.studentId === studentId && image.assessmentId === assessmentId && image.file === file
    ? image : null;
}
