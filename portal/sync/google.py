"""Find and download the volunteer logs in Google Drive, with read-only access.

The folder for each year is set in the portal. The key that signs in lives
outside this repository; ~/.config/eethal/sync.json says where:

    {"key_file": "/path/to/service-account-key.json"}
"""

import json
import re
from dataclasses import dataclass
from pathlib import Path

from .parser import WorkbookError, clean, source_id

CONFIG = Path.home() / ".config/eethal/sync.json"
READ_ONLY = "https://www.googleapis.com/auth/drive.readonly"
FILES = "https://www.googleapis.com/drive/v3/files"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SHEET = "application/vnd.google-apps.spreadsheet"
FOLDER = "application/vnd.google-apps.folder"
MAX_DEPTH = 3


@dataclass(frozen=True)
class Log:
    google_id: str
    year: int
    name: str
    source: str | None
    status: str  # read, skipped or missing
    note: str = ""


def read_config(path: Path) -> Path:
    """Returns the key file."""
    try:
        key_file = Path(json.loads(path.read_text())["key_file"]).expanduser()
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise WorkbookError(f"Could not read the Google settings in {path}; see portal/README.md") from error
    if not key_file.is_file():
        raise WorkbookError(f"Google key file not found: {key_file}")
    return key_file


def sign_in(key_file: Path):
    import truststore
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    truststore.inject_into_ssl()  # trust what this computer trusts, such as a company network filter
    return AuthorizedSession(service_account.Credentials.from_service_account_file(str(key_file), scopes=[READ_ONLY]))


def _get(session, url: str, what: str, **params):
    from google.auth.exceptions import GoogleAuthError
    from requests import RequestException

    try:
        response = session.get(url, params={**params, "supportsAllDrives": "true"}, timeout=60)
    except (RequestException, GoogleAuthError) as error:
        raise WorkbookError(f"Could not reach Google for {what}: {type(error).__name__}") from error
    if response.status_code in (403, 404):
        raise WorkbookError(f"Google refused access to {what}. Is it shared with the service account?")
    if response.status_code != 200:
        raise WorkbookError(f"Google answered {response.status_code} for {what}")
    return response


def _list_files(session, folder_id: str, what: str, depth: int = 1) -> list[dict]:
    """Everything in a folder and its subfolders."""
    # Listing a folder that is not shared gives an empty list, so check it first.
    if _get(session, f"{FILES}/{folder_id}", what, fields="mimeType").json()["mimeType"] != FOLDER:
        raise WorkbookError(f"{what} is not a Google Drive folder")
    found, page = [], {}
    while True:
        answer = _get(session, FILES, what, q=f"'{folder_id}' in parents and trashed = false", pageSize="1000",
                      fields="files(id,name,mimeType),nextPageToken", includeItemsFromAllDrives="true", **page).json()
        for file in answer["files"]:
            if file["mimeType"] != FOLDER:
                found.append(file)
            elif depth < MAX_DEPTH:
                found += _list_files(session, file["id"], f"'{file['name']}' in {what}", depth + 1)
        if not answer.get("nextPageToken"):
            return found
        page = {"pageToken": answer["nextPageToken"]}


def find_logs(session, year: int, folder_id: str) -> list[Log]:
    """The spreadsheets in a year's folder. Those that do not look like a log are marked as skipped."""
    logs = []
    for file in _list_files(session, folder_id, f"the {year} folder"):
        name = clean(file["name"])
        if file["mimeType"] not in (SHEET, XLSX):
            continue
        if not re.search(r"volunteer\s+log", name, re.IGNORECASE):
            note = "The name does not contain “volunteer log”"
        elif re.match("copy of ", name, re.IGNORECASE):
            note = "It is a copy, so its hours could be counted twice"
        elif file["mimeType"] == XLSX:
            note = "It is an Excel file; save it as a Google Sheet"
        else:
            logs.append(Log(file["id"], year, name, source_id(Path(f"{name}.xlsx")), "read"))
            continue
        logs.append(Log(file["id"], year, name, None, "skipped", note))
    return logs


def download_logs(session, years: list[dict], folder: Path) -> list[Log]:
    """Save every log for the given years into folder as {google_id}.xlsx, and return all the logs found.

    Any failure stops everything, rather than syncing some of the logs.
    """
    logs = [log for year in years for log in find_logs(session, year["year"], year["folder_id"])]
    for log in logs:
        if log.status == "read":
            content = _get(session, f"{FILES}/{log.google_id}/export", f"'{log.name}'", mimeType=XLSX).content
            (folder / f"{log.google_id}.xlsx").write_bytes(content)
    return logs
