"""Tests for the six database models, relationships and constraints."""

import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    Conversation,
    Finding,
    MedicalDocument,
    MedicalReport,
    Message,
    User,
)


def _user(session: Session, email: str = "user@example.com") -> User:
    user = User(email=email, display_name="Test User")
    session.add(user)
    session.flush()
    return user


def _document(session: Session, user: User) -> MedicalDocument:
    document = MedicalDocument(
        user_id=user.id,
        original_filename="report.pdf",
        storage_reference="documents/report.pdf",
        mime_type="application/pdf",
        file_size=1024,
    )
    session.add(document)
    session.flush()
    return document


def _report(session: Session, document: MedicalDocument, title: str = "Blood Panel") -> MedicalReport:
    report = MedicalReport(document_id=document.id, title=title)
    session.add(report)
    session.flush()
    return report


def _finding(session: Session, report: MedicalReport) -> Finding:
    finding = Finding(
        report_id=report.id,
        title="Hemoglobin",
        description="Hemoglobin level",
        category="laboratory",
        severity="mild",
        value="13.5",
        reference_range="12.0-17.0",
        unit="g/dL",
    )
    session.add(finding)
    session.flush()
    return finding


def _conversation(session: Session, user: User, report: MedicalReport | None = None) -> Conversation:
    conversation = Conversation(
        user_id=user.id,
        report_id=report.id if report is not None else None,
        title="Questions about my report",
    )
    session.add(conversation)
    session.flush()
    return conversation


def _message(session: Session, conversation: Conversation) -> Message:
    message = Message(
        conversation_id=conversation.id,
        role="user",
        content="What does this mean?",
    )
    session.add(message)
    session.flush()
    return message


def test_user_defaults_and_timestamps(db_session: Session) -> None:
    user = _user(db_session)
    db_session.commit()

    assert isinstance(user.id, uuid.UUID)
    assert user.is_active is True
    assert user.created_at.tzinfo is not None
    assert user.updated_at.tzinfo is not None
    assert user.created_at <= datetime.now(timezone.utc)


def test_user_updated_at_changes_on_update(db_session: Session) -> None:
    user = _user(db_session)
    db_session.commit()
    original = user.updated_at

    user.display_name = "Renamed User"
    db_session.commit()
    assert user.updated_at >= original


def test_email_unique_constraint(db_session: Session) -> None:
    _user(db_session, email="duplicate@example.com")
    db_session.commit()
    db_session.add(User(email="duplicate@example.com", display_name="Duplicate"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_user_document_relationship(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    db_session.commit()

    assert document.user_id == user.id
    assert [doc.id for doc in user.documents] == [document.id]
    assert document.user.email == user.email


def test_document_supports_multiple_reports(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    first = _report(db_session, document, title="Initial report")
    second = _report(db_session, document, title="Follow-up report")
    db_session.commit()

    assert [report.id for report in document.reports] == [first.id, second.id]
    assert first.document.id == document.id
    assert second.document.id == document.id


def test_report_findings_relationship(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    report = _report(db_session, document)
    finding = _finding(db_session, report)
    db_session.commit()

    assert [f.id for f in report.findings] == [finding.id]
    assert finding.report.id == report.id
    assert finding.value == "13.5"
    assert finding.severity == "mild"
    assert finding.unit == "g/dL"


def test_finding_optional_fields_are_nullable(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    report = _report(db_session, document)
    finding = Finding(
        report_id=report.id,
        title="Impression",
        description="No acute findings.",
        category="radiology",
    )
    db_session.add(finding)
    db_session.commit()

    assert finding.severity is None
    assert finding.value is None
    assert finding.reference_range is None
    assert finding.unit is None
    assert isinstance(finding.id, uuid.UUID)
    assert finding.created_at.tzinfo is not None


def test_conversation_messages_relationship(db_session: Session) -> None:
    user = _user(db_session)
    conversation = _conversation(db_session, user)
    message = _message(db_session, conversation)
    db_session.commit()

    assert [m.id for m in conversation.messages] == [message.id]
    assert message.conversation.id == conversation.id
    assert message.role == "user"


def test_conversation_report_is_optional(db_session: Session) -> None:
    user = _user(db_session)
    without_report = _conversation(db_session, user, report=None)
    document = _document(db_session, user)
    report = _report(db_session, document)
    with_report = _conversation(db_session, user, report=report)
    db_session.commit()

    assert without_report.report_id is None
    assert without_report.report is None
    assert with_report.report_id == report.id
    assert with_report.report.id == report.id


def test_report_metadata_json_roundtrip(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    report = _report(db_session, document)
    report.metadata_json = {"pages": 3, "modality": "MRI"}
    report.extracted_text = "Patient text"
    db_session.commit()

    refreshed = db_session.get(MedicalReport, report.id)
    assert refreshed is not None
    assert refreshed.metadata_json == {"pages": 3, "modality": "MRI"}
    assert refreshed.extracted_text == "Patient text"


def test_cascade_delete_user_removes_owned_data(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    report = _report(db_session, document)
    _finding(db_session, report)
    conversation = _conversation(db_session, user, report=report)
    _message(db_session, conversation)
    db_session.commit()

    db_session.delete(user)
    db_session.commit()

    for model in (MedicalDocument, MedicalReport, Finding, Conversation, Message):
        count = db_session.scalar(select(func.count()).select_from(model))
        assert count == 0


def test_cascade_delete_document_removes_reports_and_findings(db_session: Session) -> None:
    user = _user(db_session)
    other_document = _document(db_session, user)
    other_report = _report(db_session, other_document, title="Unrelated")
    document = _document(db_session, user)
    report = _report(db_session, document)
    _finding(db_session, report)
    db_session.commit()

    db_session.delete(document)
    db_session.commit()

    assert db_session.scalar(select(func.count()).select_from(MedicalReport)) == 1
    assert db_session.scalar(select(func.count()).select_from(Finding)) == 0
    remaining = db_session.scalars(select(MedicalReport)).one()
    assert remaining.id == other_report.id


def test_deleting_report_preserves_conversations_and_clears_link(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    report = _report(db_session, document)
    conversation = _conversation(db_session, user, report=report)
    _message(db_session, conversation)
    db_session.commit()

    db_session.delete(report)
    db_session.commit()

    surviving = db_session.get(Conversation, conversation.id)
    assert surviving is not None
    assert surviving.report_id is None
    assert len(surviving.messages) == 1


def test_cascade_delete_conversation_removes_messages(db_session: Session) -> None:
    user = _user(db_session)
    conversation = _conversation(db_session, user)
    _message(db_session, conversation)
    db_session.commit()

    db_session.delete(conversation)
    db_session.commit()

    assert db_session.scalar(select(func.count()).select_from(Message)) == 0


def test_database_level_cascade_on_raw_delete(db_session: Session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    report = _report(db_session, document)
    _finding(db_session, report)
    db_session.commit()

    db_session.execute(delete(User).where(User.id == user.id))
    db_session.commit()

    assert db_session.scalar(select(func.count()).select_from(MedicalDocument)) == 0
    assert db_session.scalar(select(func.count()).select_from(MedicalReport)) == 0
    assert db_session.scalar(select(func.count()).select_from(Finding)) == 0
