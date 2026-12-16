"""Inline image writes must stay with their parent, including on partial failure."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from functions import authoring


def test_restricted_draft_rolls_back_partial_image_registration(monkeypatch):
    storage = SimpleNamespace(write_bytes=AsyncMock(), delete=AsyncMock())
    monkeypatch.setattr(authoring, "files", storage)
    monkeypatch.setattr(authoring, "docs_ensure_file_grant", AsyncMock())
    remove = AsyncMock()
    monkeypatch.setattr(authoring, "docs_delete_attachment", remove)
    content, images = authoring._prepare_inline_images(
        '<img src="cid:one"><p>Next step</p><img src="cid:two">',
        [{"key": key, "file_name": f"{key}.png", "content_type": "image/png", "content_base64": "aGVsbG8="}
         for key in ("one", "two")],
    )
    first, second = [image["attachment_id"] for image in images]
    assert content.index(first) < content.index("Next step") < content.index(second)
    register = AsyncMock(side_effect=[{"attachment_id": first}, RuntimeError("registration failed")])
    monkeypatch.setattr(authoring, "docs_register_attachment", register)
    with pytest.raises(RuntimeError, match="registration failed"):
        asyncio.run(authoring._store_inline_images("client", "doc", images, restricted=True))
    remove.assert_awaited_once_with(first)
    for call in [*storage.write_bytes.await_args_list, *storage.delete.await_args_list]:
        assert call.args[0].startswith("client/bifrost/documents/doc/")
        assert call.kwargs["location"] == "docs-restricted-attachments"
        assert call.kwargs["scope"] == "client"
    assert any(second in call.args[0] for call in storage.delete.await_args_list)


def test_unmatched_screenshot_cannot_be_saved_as_a_broken_reference():
    with pytest.raises(authoring.UserError, match="matching"):
        authoring._prepare_inline_images('<p>Open settings</p><img src="cid:missing">', None)
