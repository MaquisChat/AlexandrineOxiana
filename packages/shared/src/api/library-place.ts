/**
 * R447 (Task FR-A23): what "Choose a library" asks the service before a library is open — a suggested folder for a
 * new library, and the free room on the disk under a folder. For the desktop app's screens only.
 */

/** `GET /libraries/suggested-folder`: the folder to offer, absent when there is none to offer. */
export interface LibrarySuggestedFolderResponse {
  folder?: string;
}

/** `POST /libraries/folder-room`: a full local path, in the body (never in the address). */
export interface LibraryFolderRoomRequest {
  path: string;
}

/** Its answer: the free bytes of the disk under the folder (or the nearest existing folder above it), absent when they cannot be told. */
export interface LibraryFolderRoomResponse {
  freeBytes?: number;
  /**
   * FR-707: true when the folder is kept in step by a cloud service (iCloud Drive, Dropbox, OneDrive …), told as the Move
   * library screen tells a cloud-synced destination (by the path, and by its real path); absent otherwise.
   */
  cloudSynced?: true;
}

/** FR-707: what "Choose a library" says under the box when the folder in it is kept in step by a cloud service. */
export const LIBRARY_CLOUD_FOLDER_TEXT =
  "That folder is cloud-synced: what is kept in it is copied to the cloud service. By default, a project's rules do not allow its data in such a place, and its backups there would be refused. Choose a folder on this computer's disk or on an external drive instead.";
