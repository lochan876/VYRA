"""Medical document metadata model.

Stores metadata only; file bytes are never persisted in PostgreSQL.
"""

import uuid
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

if TYPE_CHECKING:
    from app.models.medical_report import MedicalReport
    from app.models.user import User


class MedicalDocument(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "medical_documents"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_reference: Mapped[str] = mapped_column(String(1024), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(255), nullable=False)
    file_size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    processing_status: Mapped[str] = mapped_column(
        String(50), default="pending", nullable=False
    )

    user: Mapped["User"] = relationship(back_populates="documents")
    reports: Mapped[list["MedicalReport"]] = relationship(
        back_populates="document", cascade="all, delete-orphan"
    )
