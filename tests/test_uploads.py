"""Image upload validation tests."""

import io

import pytest
from fastapi import HTTPException, UploadFile
from PIL import Image
from starlette.datastructures import Headers

from src.uploads import safe_upload_name, validate_image_upload


def valid_png():
    output = io.BytesIO()
    Image.new("RGBA", (2, 2), "green").save(output, format="PNG")
    return output.getvalue()


@pytest.mark.anyio
async def test_validates_magic_bytes_and_safe_name():
    upload = UploadFile(
        io.BytesIO(valid_png()),
        filename="../bad name.png",
        headers=Headers({"content-type": "image/png"}),
    )
    assert await validate_image_upload(upload)
    name = safe_upload_name("user", upload.filename, upload.content_type)
    assert ".." not in name
    assert "/" not in name


@pytest.mark.anyio
async def test_rejects_spoofed_image():
    upload = UploadFile(
        io.BytesIO(b"not an image"),
        filename="fake.png",
        headers=Headers({"content-type": "image/png"}),
    )
    with pytest.raises(HTTPException) as invalid:
        await validate_image_upload(upload)
    assert invalid.value.status_code == 422


@pytest.mark.anyio
async def test_rejects_header_only_image():
    upload = UploadFile(io.BytesIO(b"\x89PNG\r\n\x1a\ncontent"),
                        headers=Headers({"content-type": "image/png"}))
    with pytest.raises(HTTPException) as invalid:
        await validate_image_upload(upload)
    assert invalid.value.status_code == 422


@pytest.mark.anyio
async def test_removes_trailing_payload():
    upload = UploadFile(io.BytesIO(valid_png() + b"<script>unsafe()</script>"),
                        headers=Headers({"content-type": "image/png"}))
    result = await validate_image_upload(upload)
    assert b"<script>" not in result
    with Image.open(io.BytesIO(result)) as decoded:
        assert decoded.size == (2, 2)
        assert decoded.getpixel((0, 0)) == (0, 128, 0, 255)


@pytest.mark.anyio
async def test_rejects_pixel_budget_before_decode(monkeypatch):
    monkeypatch.setattr("src.uploads.MAX_IMAGE_PIXELS", 3)
    upload = UploadFile(io.BytesIO(valid_png()),
                        headers=Headers({"content-type": "image/png"}))
    with pytest.raises(HTTPException) as invalid:
        await validate_image_upload(upload)
    assert invalid.value.status_code == 413


@pytest.mark.anyio
@pytest.mark.parametrize("image_format,mime", [("JPEG", "image/jpeg"), ("WEBP", "image/webp")])
async def test_supported_formats_strip_private_metadata(image_format, mime):
    output = io.BytesIO()
    exif = Image.Exif()
    exif[270] = "private location notes"
    Image.new("RGB", (2, 2), "green").save(output, format=image_format, exif=exif)
    upload = UploadFile(io.BytesIO(output.getvalue()), headers=Headers({"content-type": mime}))
    result = await validate_image_upload(upload)
    assert b"private location notes" not in result
    with Image.open(io.BytesIO(result)) as decoded:
        decoded.load()
        assert decoded.format == image_format
        assert decoded.size == (2, 2)
        assert not decoded.getexif()


@pytest.mark.anyio
async def test_rejects_declared_format_mismatch():
    upload = UploadFile(io.BytesIO(valid_png()), headers=Headers({"content-type": "image/jpeg"}))
    with pytest.raises(HTTPException) as invalid:
        await validate_image_upload(upload)
    assert invalid.value.status_code == 422
