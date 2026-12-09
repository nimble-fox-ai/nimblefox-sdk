class_name NimbleFoxResult
extends RefCounted
## The answer to one Nimble Fox call: `ok` with its `value`, or an error with its `code`.
##
## Codes are the SDK's: UNAVAILABLE (not on a Nimble Fox page, or not a web build), NO_ANSWER, RATE_LIMITED,
## BAD_REQUEST, NETWORK, … Retry only when `retryable` is true, after `retry_after_ms` when it is above 0.

var ok := false
var value: Variant = null
var code := ""
var message := ""
var retryable := false
var retry_after_ms := 0


static func success(v: Variant) -> NimbleFoxResult:
	var r := NimbleFoxResult.new()
	r.ok = true
	r.value = v
	return r


static func failure(error_code: String, error_message: String, can_retry := false, after_ms := 0) -> NimbleFoxResult:
	var r := NimbleFoxResult.new()
	r.code = error_code
	r.message = error_message
	r.retryable = can_retry
	r.retry_after_ms = after_ms
	return r


func _to_string() -> String:
	return "NimbleFoxResult(ok, %s)" % [value] if ok else "NimbleFoxResult(%s: %s)" % [code, message]
