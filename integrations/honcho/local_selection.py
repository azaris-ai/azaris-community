# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright 2026 Azaris LLC. Added to Honcho on December 17, 2026.
# Comes without any warranty. See LICENSE beside this file's source.
"""Extractive variant of Honcho's worker for small offline models."""

import re
from typing import Literal

from pydantic import BaseModel, Field

from src.utils.representation import ExplicitObservationBase, PromptRepresentation


class Decision(BaseModel):
    sentence_number: int
    category: Literal["preference", "personal_fact", "project_decision", "skip"]


class Selection(BaseModel):
    # Tiny models often close an unconstrained JSON array immediately.
    # An explicit skip category lets the model reject every candidate.
    decisions: list[Decision] = Field(min_length=1)


def candidates(texts):
    sentences = {}
    for text in texts:
        for line in re.split(r"(?<=[.!?])\s+|[\r\n]+", text):
            line = line.strip()
            if line and len(line) <= 600 and not line.endswith("?"):
                sentences[line] = None
            if len(sentences) == 80:
                return list(sentences)
    return list(sentences)


def selection_prompt(lines):
    return (
        "Classify every numbered sentence into preference, personal_fact, "
        "project_decision or skip. Use skip for requests, credentials, "
        "questions and casual chatter.\n"
        + "\n".join(f"{i}. {line}" for i, line in enumerate(lines, 1))
    )


def observations(lines, result):
    # Only indices leave the model. Invalid and duplicate choices cannot add
    # a new assertion or alter the wording (including negations).
    chosen = {d.sentence_number for d in result.decisions if d.category != "skip"}
    return PromptRepresentation(explicit=[
        ExplicitObservationBase(content=text)
        for i, text in enumerate(lines, start=1) if i in chosen
    ][:12])
