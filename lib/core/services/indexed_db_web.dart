// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use
import 'dart:html' as html;
import 'dart:typed_data';

dynamic getIndexedDBFactory() => html.window.indexedDB;

String? createObjectUrlFromBytes(Uint8List bytes, String mimeType) {
  try {
    final blob = html.Blob([bytes.buffer], mimeType);
    return html.Url.createObjectUrlFromBlob(blob);
  } catch (e) {
    return null;
  }
}

void saveToLocalStorage(String key, String value) {
  try {
    html.window.localStorage[key] = value;
  } catch (_) {}
}

String? getFromLocalStorage(String key) {
  try {
    return html.window.localStorage[key];
  } catch (_) {
    return null;
  }
}
