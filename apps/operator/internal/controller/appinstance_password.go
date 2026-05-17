package controller

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
)

// pwAlphabet excludes look-alikes (0/O/o, 1/l/I) and characters that need
// URL-escaping in connection strings (/, +, :, @, %, &, ?, #, etc.).
const pwAlphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// generatePassword returns a cryptographically random password of length n.
// Returns an error if crypto/rand fails — the caller surfaces this as a
// condition rather than panicking the whole manager process (the old code
// did the latter, which would crash all reconciliations for one unlucky CR).
func generatePassword(n int) (string, error) {
	if n <= 0 {
		return "", nil
	}
	out := make([]byte, n)
	// 4 random bytes per output char, reduced modulo |alphabet|. Bias for
	// an alphabet of 55 vs. 2^32 is ≈1.3e-8 per character — negligible.
	buf := make([]byte, n*4)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("crypto/rand: %w", err)
	}
	for i := range n {
		idx := binary.BigEndian.Uint32(buf[i*4:(i+1)*4]) % uint32(len(pwAlphabet))
		out[i] = pwAlphabet[idx]
	}
	return string(out), nil
}
