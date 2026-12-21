"""Pydantic models for the application health contract."""

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str = Field(examples=["ok"])
    application: str = Field(examples=["VYRA API"])
    version: str = Field(examples=["2.0.0"])
    environment: str = Field(examples=["development"])


class ReadinessResponse(HealthResponse):
    database: str = Field(examples=["ok"])
