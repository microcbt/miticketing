"""File and image upload validation helpers."""

from io import BytesIO
from pathlib import Path

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000
IMAGE_FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
MAGIC_BYTES = {
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/webp": (b"RIFF",),
}


async def validate_image_upload(upload: UploadFile) -> bytes:
    if upload.content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=422, detail="Unsupported image type")
    data = await upload.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds 5 MB")
    if not any(data.startswith(prefix) for prefix in MAGIC_BYTES[upload.content_type]):
        raise HTTPException(status_code=422, detail="Image content does not match type")
    if upload.content_type == "image/webp" and data[8:12] != b"WEBP":
        raise HTTPException(status_code=422, detail="Invalid WebP image")
    return await run_in_threadpool(sanitize_image, data, upload.content_type)


def sanitize_image(data: bytes, content_type: str) -> bytes:
    """Decode bounded images and persist only re-encoded pixels, not supplied metadata."""
    image_format = IMAGE_FORMATS[content_type]
    try:
        with Image.open(BytesIO(data), formats=[image_format]) as source:
            if source.width * source.height > MAX_IMAGE_PIXELS:
                raise HTTPException(413, "Image exceeds 16 megapixels")
            if getattr(source, "n_frames", 1) != 1:
                raise HTTPException(422, "Animated images are not supported")
            source.verify()
        with Image.open(BytesIO(data), formats=[image_format]) as source:
            source.load()
            oriented = ImageOps.exif_transpose(source)
            pixels = oriented.convert("RGB" if image_format == "JPEG" else "RGBA")
            pixels.info.clear()
            output = BytesIO()
            pixels.save(output, format=image_format)
            sanitized = output.getvalue()
        if len(sanitized) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "Decoded image exceeds 5 MB; resize it and try again")
        return sanitized
    except Image.DecompressionBombError as exc:
        raise HTTPException(413, "Image dimensions are too large") from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise HTTPException(422, "Invalid or damaged image") from exc


def safe_upload_name(user_id: str, original_name: str | None, content_type: str) -> str:
    extension = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[content_type]
    stem = Path(original_name or "upload").stem[:30]
    sanitized = "".join(character for character in stem if character.isalnum() or character in "-_")
    return f"{user_id}-{sanitized or 'upload'}{extension}"
