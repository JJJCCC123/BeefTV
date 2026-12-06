// Package transcription executes speech-to-text for authorized local media.
//
// The executor preprocesses authorized media to 16 kHz mono PCM, posts it to
// an installed plugin runner or configured whisper.cpp /inference endpoint,
// and returns segments plus SRT. Model-specific code stays in the plugin runner.
// This package must not import internal/app. Workspace task status and feature
// gates stay in the application adapter.
package transcription
