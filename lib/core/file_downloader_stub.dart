import 'file_downloader.dart';

/// Override the factory to use stub implementation on non-web platforms.
@pragma('vm:entry-point')
FileDownloader createFileDownloader() => StubFileDownloader();