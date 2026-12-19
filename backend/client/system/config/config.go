// Package config owns the private, local clawctl connection state.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type State struct {
	Server string `json:"server"`
	Token  string `json:"token,omitempty"`
	// CAFile is an optional PEM root used only for a deliberately private TLS
	// deployment. It is an operator supplied trust decision, never a bypass of
	// certificate verification.
	CAFile string `json:"ca_file,omitempty"`
}

func Dir() (string, error) {
	if value := os.Getenv("CLAWRIUM_CONFIG_DIR"); value != "" {
		return value, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "clawrium"), nil
}

func path() (string, error) { d, err := Dir(); return filepath.Join(d, "clawctl.json"), err }

func secure(path string, dir bool) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("unsafe symlink at %s", path)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("unsafe permissions on %s; require owner-only access", path)
	}
	if dir && !info.IsDir() {
		return fmt.Errorf("%s is not a directory", path)
	}
	if !dir && !info.Mode().IsRegular() {
		return fmt.Errorf("%s is not a regular credential file", path)
	}
	return nil
}

func Load() (State, error) {
	p, err := path()
	if err != nil {
		return State{}, err
	}
	if err := secure(filepath.Dir(p), true); err != nil && !errors.Is(err, os.ErrNotExist) {
		return State{}, err
	}
	if err := secure(p, false); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return State{}, nil
		}
		return State{}, err
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return State{}, err
	}
	var s State
	if err := json.Unmarshal(b, &s); err != nil {
		return State{}, fmt.Errorf("read config: %w", err)
	}
	s.Server = strings.TrimRight(strings.TrimSpace(s.Server), "/")
	return s, nil
}

func Save(s State) error {
	d, err := Dir()
	if err != nil {
		return err
	}
	// Refuse an existing leaf before MkdirAll: MkdirAll otherwise follows a
	// leaf symlink while creating children below it.
	if info, statErr := os.Lstat(d); statErr == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("unsafe symlink at %s", d)
		}
		if !info.IsDir() {
			return fmt.Errorf("%s is not a directory", d)
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return statErr
	}
	// MkdirAll is intentional: UserConfigDir commonly returns ~/.config, which
	// need not exist on a first-use Linux account, and an explicit test or
	// automation directory may have several missing components.  It never
	// changes permissions on a directory that already existed.
	if err := os.MkdirAll(d, 0o700); err != nil {
		return fmt.Errorf("create config directory: %w", err)
	}
	if err := secure(d, true); err != nil {
		return err
	}
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	p := filepath.Join(d, "clawctl.json")
	// Do not replace a symlink, device, or directory.  Rename would otherwise
	// make an unsafe pre-existing credential target surprisingly mutable.
	if err := secure(p, false); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	t, err := os.CreateTemp(d, ".clawctl-")
	if err != nil {
		return err
	}
	tmp := t.Name()
	defer os.Remove(tmp)
	err = t.Chmod(0o600)
	if err == nil {
		_, err = t.Write(append(b, '\n'))
	}
	if err == nil {
		err = t.Sync()
	}
	if closeErr := t.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(tmp, p); err != nil {
		return err
	}
	return nil
}
