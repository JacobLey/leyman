---
"populate-files": patch
---

Files are replaced rather than written over. New content goes to a temporary file beside each file, which is then renamed into place, so a full disk or a file that can't be written leaves every file as it was, a killed process can't leave half of one, and a program reading a file never sees part of its new content. A file keeps its mode, and a symbolic link stays a link.

The manifest is written after every other file. When one file failed, the manifest used to list its new content anyway, and the next run refused the file as edited.
