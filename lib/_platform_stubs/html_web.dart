// ignore_for_file: avoid_web_libraries_in_flutter
import 'dart:html' as html;

/// Web implementation — queries the DOM video element.
Object? queryVideoElement() => html.document.querySelector('video');
