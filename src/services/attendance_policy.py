"""Shared qualification rule for attendance, points and recognition counts."""

from src.models import VerificationMethod


def verification_qualifies(required, valid, *, organizer_rejected: bool = False) -> bool:
    if organizer_rejected:
        return False
    return (VerificationMethod.ORGANIZER in valid
            or {VerificationMethod(method) for method in required}.issubset(valid))
