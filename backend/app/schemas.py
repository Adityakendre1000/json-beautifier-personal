from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Settings(StrictModel):
    privacy_mode: bool = True
    history_enabled: bool = False
    auto_save: bool = False
    max_unpinned: int = Field(default=30, ge=1, le=1000)
    max_document_bytes: int = Field(default=1024 * 1024, ge=1, le=10 * 1024 * 1024)
    retention_days: int = Field(default=7, ge=1, le=3650)
    max_total_bytes: int = Field(default=25 * 1024 * 1024, ge=1, le=256 * 1024 * 1024)


class FormattingOptions(StrictModel):
    indent: Annotated[int, Field(ge=1, le=16)] | Literal["tab", "tabs", "\t"] = 2
    lineEnding: Literal["LF", "CRLF", "lf", "crlf", "\n", "\r\n"] = "LF"
    trailingNewline: bool = False
    sort: Literal["asc", "desc", "none"] | bool = "none"


Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class HistoryCreate(StrictModel):
    title: Title
    input: str = Field(min_length=1, max_length=10 * 1024 * 1024)
    operation: str = Field(default="manual", min_length=1, max_length=64)
    options: FormattingOptions = Field(default_factory=FormattingOptions)

    @field_validator("title", "input", "operation")
    @classmethod
    def valid_utf8(cls, value: str) -> str:
        try:
            value.encode("utf-8")
        except UnicodeEncodeError as exc:
            raise ValueError("Invalid Unicode") from exc
        return value


class HistoryPatch(StrictModel):
    title: Title | None = None
    pinned: bool | None = None

    @field_validator("title", "pinned")
    @classmethod
    def non_null(cls, value):
        if value is None:
            raise ValueError("Expected a value")
        if isinstance(value, str):
            return HistoryCreate.valid_utf8(value)
        return value
