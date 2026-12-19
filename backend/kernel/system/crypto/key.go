// Package crypto owns kernel-managed cryptographic material.
package crypto

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// EnsureKey creates a 32-byte installation key only for a never-initialized volume.
func EnsureKey(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return fmt.Errorf("create encryption key directory: %w", err)
	}
	markerPath := path + ".initialized"
	markerInfo, markerErr := os.Lstat(markerPath)
	keyInfo, keyErr := os.Lstat(path)
	if keyErr == nil {
		if !keyInfo.Mode().IsRegular() {
			return errors.New("encryption key must be a regular file")
		}
		if keyInfo.Mode().Perm()&0077 != 0 {
			return errors.New("encryption key permissions are too broad")
		}
		data, readErr := os.ReadFile(path)
		if readErr != nil {
			return fmt.Errorf("encryption key is unreadable: %w", readErr)
		}
		if len(data) != 32 {
			return errors.New("encryption key is invalid (expected 32 bytes)")
		}
		if errors.Is(markerErr, os.ErrNotExist) {
			return errors.New("encryption key initialization marker is missing; refusing inconsistent key state")
		}
		if markerErr != nil {
			return fmt.Errorf("encryption key initialization marker is unreadable: %w", markerErr)
		}
		if !markerInfo.Mode().IsRegular() {
			return errors.New("encryption key initialization marker must be a regular file")
		}
		if markerInfo.Mode().Perm()&0077 != 0 {
			return errors.New("encryption key initialization marker permissions are too broad")
		}
		marker, readErr := os.ReadFile(markerPath)
		if readErr != nil || string(marker) != "initialized\n" {
			return errors.New("encryption key initialization marker is invalid")
		}
		return nil
	} else if !errors.Is(keyErr, os.ErrNotExist) {
		return fmt.Errorf("encryption key is unreadable: %w", keyErr)
	}
	if markerErr == nil {
		return errors.New("encryption key is missing after initialization; refusing to generate a replacement")
	}
	if !errors.Is(markerErr, os.ErrNotExist) {
		return fmt.Errorf("encryption key initialization marker is unreadable: %w", markerErr)
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return fmt.Errorf("generate encryption key: %w", err)
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("create encryption key: %w", err)
	}
	if n, err := f.Write(key); err != nil {
		f.Close()
		return fmt.Errorf("write encryption key: %w", err)
	} else if n != len(key) {
		f.Close()
		return errors.New("write encryption key: short write")
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return fmt.Errorf("sync encryption key: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close encryption key: %w", err)
	}
	markerFile, err := os.OpenFile(markerPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("create encryption key marker: %w", err)
	}
	marker := []byte("initialized\n")
	if n, err := markerFile.Write(marker); err != nil {
		markerFile.Close()
		return fmt.Errorf("write encryption key marker: %w", err)
	} else if n != len(marker) {
		markerFile.Close()
		return errors.New("write encryption key marker: short write")
	}
	if err := markerFile.Sync(); err != nil {
		markerFile.Close()
		return fmt.Errorf("sync encryption key marker: %w", err)
	}
	if err := markerFile.Close(); err != nil {
		return fmt.Errorf("close encryption key marker: %w", err)
	}
	return nil
}
