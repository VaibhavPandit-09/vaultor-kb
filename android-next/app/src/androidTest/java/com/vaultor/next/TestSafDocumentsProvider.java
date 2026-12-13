package com.vaultor.next;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract.Document;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Pure Java ContentProvider (zero kotlin-stdlib dependency when hosted in standalone .test UID)
 * implementing DocumentsContract columns (FLAG_SUPPORTS_WRITE vs 0) and "r" / "rwt" file streams.
 */
public class TestSafDocumentsProvider extends ContentProvider {
    public static final String AUTHORITY = "com.vaultor.app.next.dev.test.saf";
    public static final String DOC_RW = "rw-note";
    public static final String DOC_RO = "ro-note";

    public static Uri uriFor(String docId) {
        return Uri.parse("content://" + AUTHORITY + "/document/" + docId);
    }

    private File docFile(String documentId) {
        File dir = new File(getContext().getCacheDir(), "test-saf-provider");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        File file = new File(dir, documentId + ".md");
        if (!file.exists()) {
            try (FileOutputStream fos = new FileOutputStream(file)) {
                fos.write(("# Initial " + documentId + "\n\nBody\n").getBytes(StandardCharsets.UTF_8));
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        }
        return file;
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        String docId = uri.getLastPathSegment();
        if (docId == null) {
            throw new IllegalArgumentException("Missing doc id in " + uri);
        }
        File file = docFile(docId);
        String[] cols = projection != null ? projection : new String[]{
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
            Document.COLUMN_LAST_MODIFIED,
            Document.COLUMN_FLAGS,
        };
        int flags = DOC_RO.equals(docId) ? 0 : Document.FLAG_SUPPORTS_WRITE;
        MatrixCursor cursor = new MatrixCursor(cols);
        MatrixCursor.RowBuilder row = cursor.newRow();
        for (String col : cols) {
            if (Document.COLUMN_DOCUMENT_ID.equals(col)) {
                row.add(docId);
            } else if (Document.COLUMN_DISPLAY_NAME.equals(col)) {
                row.add(file.getName());
            } else if (Document.COLUMN_MIME_TYPE.equals(col)) {
                row.add("text/markdown");
            } else if (Document.COLUMN_SIZE.equals(col)) {
                row.add(file.length());
            } else if (Document.COLUMN_LAST_MODIFIED.equals(col)) {
                row.add(file.lastModified());
            } else if (Document.COLUMN_FLAGS.equals(col)) {
                row.add(flags);
            } else {
                row.add(null);
            }
        }
        return cursor;
    }

    @Override
    public String getType(Uri uri) {
        return "text/markdown";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String docId = uri.getLastPathSegment();
        if (docId == null) {
            throw new FileNotFoundException(uri.toString());
        }
        File file = docFile(docId);
        if (!file.exists()) {
            throw new FileNotFoundException(uri.toString());
        }
        if (DOC_RO.equals(docId) && mode != null && mode.contains("w")) {
            throw new SecurityException("Read-only document");
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode));
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
