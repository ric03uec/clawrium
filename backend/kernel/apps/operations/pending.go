package operations

// A host that has been saved but not set up is its durable enrollment record.
// This file owns saving, editing, showing and deleting it. It never expires,
// has no operations, and cannot receive a sandbox until it is initialized.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

// ErrNotSetUp refuses work that needs an initialized host.
var ErrNotSetUp = errors.New("host is not set up yet")

var errNameTaken = errors.New("host name already exists")

// SetupRequest saves a host. EnrollmentID edits one that is already saved.
type SetupRequest struct {
	Name         string            `json:"name"`
	Address      string            `json:"address"`
	User         string            `json:"user"`
	Labels       map[string]string `json:"labels"`
	EnrollmentID string            `json:"enrollment_id"`
}

// Setup saves a new host and returns its enrollment ID and setup script.
func (s *Service) Setup(name, address, user string, labels map[string]string) (string, string, error) {
	return s.SaveHost(SetupRequest{Name: name, Address: address, User: user, Labels: labels})
}

// SaveHost is safe to repeat: the same request returns the saved host.
func (s *Service) SaveHost(in SetupRequest) (string, string, error) {
	if !safeTarget.MatchString(in.Name) {
		return "", "", fmt.Errorf("invalid host name or address")
	}
	address, err := normalizeAddress(in.Address)
	if err != nil {
		return "", "", err
	}
	in.Address = address
	if in.User == "" {
		in.User = "clawrium"
	}
	if !safeUser.MatchString(in.User) {
		return "", "", fmt.Errorf("invalid ssh user")
	}
	for k, v := range in.Labels {
		if k == "" || v == "" {
			return "", "", fmt.Errorf("labels must have string keys and values")
		}
		if strings.ContainsFunc(k+v, func(r rune) bool { return unicode.In(r, unicode.Cc, unicode.Cf) }) {
			return "", "", fmt.Errorf("labels and description must not contain control or formatting characters")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.resolveLocked(in.Name) != nil {
		return "", "", errNameTaken
	}
	named := s.pendingLocked(in.Name)
	if in.EnrollmentID == "" {
		if named == nil {
			return s.createPendingLocked(in, timestamp(), "", func(tx pgx.Tx) error {
				return activity.Write(context.Background(), tx, hostRecord(in.Name, in.Name, activity.Create))
			})
		}
		if !sameAddress(named.Address, in.Address) || named.User != in.User || !maps.Equal(named.Labels, in.Labels) {
			return "", "", errNameTaken
		}
		return named.ID, setupBlock(named.User, named.PublicKey), nil
	}
	old := s.enrollments[in.EnrollmentID]
	if old == nil {
		return "", "", fmt.Errorf("enrollment not found")
	}
	if named != nil && named != old {
		return "", "", errNameTaken
	}
	var changes []string
	if old.HostID != in.Name {
		changes = append(changes, "Renamed from "+old.HostID)
	}
	if old.Address != in.Address {
		changes = append(changes, "Address changed")
	}
	if old.User != in.User {
		changes = append(changes, "SSH user changed")
	}
	if !maps.Equal(old.Labels, in.Labels) {
		changes = append(changes, "Labels changed")
	}
	record := func(tx pgx.Tx) error {
		if len(changes) == 0 {
			return nil
		}
		if old.HostID != in.Name {
			if err := activity.Move(context.Background(), tx, activity.Host, old.HostID, in.Name); err != nil {
				return err
			}
		}
		r := hostRecord(in.Name, in.Name, activity.Edit)
		r.Summary = activity.Changes(changes)
		return activity.Write(context.Background(), tx, r)
	}
	// The key is named for the host and the script for the account, so either
	// change makes a new record with a new key.
	if old.HostID != in.Name || old.User != in.User {
		moved := old.HostID != in.Name && len(s.validations[old.HostID]) > 0
		id, block, err := s.createPendingLocked(in, old.CreatedAt, old.ID, func(tx pgx.Tx) error {
			if moved {
				if _, err := tx.Exec(context.Background(), `UPDATE host_validations SET host_id=$2 WHERE host_id=$1`, old.HostID, in.Name); err != nil {
					return err
				}
			}
			return record(tx)
		})
		if err != nil {
			return "", "", err
		}
		if moved {
			s.validations[in.Name] = s.validations[old.HostID]
			delete(s.validations, old.HostID)
		}
		return id, block, s.forgetPendingLocked(old)
	}
	next := &enrollment{ID: old.ID, HostID: old.HostID, Address: in.Address, User: old.User, Labels: maps.Clone(in.Labels), IdentityPath: old.IdentityPath, PublicKey: old.PublicKey, CreatedAt: old.CreatedAt, UpdatedAt: old.UpdatedAt}
	if old.Address != in.Address || !maps.Equal(old.Labels, in.Labels) {
		next.UpdatedAt = timestamp()
	}
	if sameAddress(old.Address, in.Address) {
		next.MachineIdentity, next.Platform = old.MachineIdentity, old.Platform
	} else if err := os.Remove(old.IdentityPath + ".known_hosts"); err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", "", err
	}
	labels, _ := json.Marshal(next.Labels)
	if err := s.inTx(func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `UPDATE host_enrollments SET address=$2,labels=$3,machine_identity=NULLIF($4,''),platform=NULLIF($5,''),verified_at=CASE WHEN $5='' THEN NULL ELSE verified_at END,updated_at=$6 WHERE id=$1`, next.ID, next.Address, labels, next.MachineIdentity, next.Platform, next.UpdatedAt); err != nil {
			return err
		}
		return record(tx)
	}); err != nil {
		return "", "", err
	}
	s.enrollments[next.ID] = next
	return next.ID, setupBlock(next.User, next.PublicKey), nil
}

// createPendingLocked takes the time the person added the host, which outlives
// a replaced record.
// The record of the change, and the removal of a replaced row, are saved with
// the new one.
func (s *Service) createPendingLocked(in SetupRequest, created time.Time, replaced string, record func(pgx.Tx) error) (string, string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	id := "enr-" + hex.EncodeToString(b)
	dir := s.enrollmentDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", "", err
	}
	path := filepath.Join(dir, id)
	cmd := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", path, "-C", "clawrium-host-"+in.Name)
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", "", fmt.Errorf("create kernel ssh key: %s", strings.TrimSpace(string(out)))
	}
	_ = os.Chmod(path, 0600)
	pub, err := os.ReadFile(path + ".pub")
	if err != nil {
		return "", "", err
	}
	e := &enrollment{ID: id, HostID: in.Name, Address: in.Address, User: in.User, Labels: maps.Clone(in.Labels), IdentityPath: path, PublicKey: strings.TrimSpace(string(pub)), CreatedAt: created, UpdatedAt: timestamp()}
	labels, _ := json.Marshal(e.Labels)
	if err := s.inTx(func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `DELETE FROM host_enrollments WHERE id=$1`, replaced); err != nil {
			return err
		}
		if _, err := tx.Exec(context.Background(), `INSERT INTO host_enrollments(id,host_id,address,ssh_user,labels,identity_path,public_key,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, e.HostID, e.Address, e.User, labels, path, e.PublicKey, e.CreatedAt, e.UpdatedAt); err != nil {
			return err
		}
		return record(tx)
	}); err != nil {
		_ = os.Remove(path)
		_ = os.Remove(path + ".pub")
		return "", "", err
	}
	s.enrollments[id] = e
	return id, setupBlock(e.User, e.PublicKey), nil
}

func (s *Service) pendingLocked(name string) *enrollment {
	for _, e := range s.enrollments {
		if e.HostID == name {
			return e
		}
	}
	return nil
}

// deletePendingLocked forgets the record and its key. It does not contact the
// machine, where an already-run setup script leaves only the public key.
func (s *Service) deletePendingLocked(e *enrollment) error {
	if err := s.inTx(func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `DELETE FROM host_enrollments WHERE id=$1`, e.ID); err != nil {
			return err
		}
		if err := activity.Write(context.Background(), tx, hostRecord(e.HostID, e.HostID, activity.Delete)); err != nil {
			return err
		}
		return activity.Forget(context.Background(), tx, activity.Host, e.HostID)
	}); err != nil {
		return fmt.Errorf("delete host: %w", err)
	}
	return s.forgetPendingLocked(e)
}

// forgetPendingLocked drops what the kernel keeps beside a row that is gone.
func (s *Service) forgetPendingLocked(e *enrollment) error {
	delete(s.enrollments, e.ID)
	if s.pendingLocked(e.HostID) == nil {
		s.forgetValidationsLocked(e.HostID)
	}
	for _, suffix := range []string{"", ".pub", ".known_hosts"} {
		if err := os.Remove(e.IdentityPath + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("delete host key: %w", err)
		}
	}
	return nil
}

func pendingHost(e *enrollment) *Host {
	h := &Host{ID: e.HostID, Name: e.HostID, Kind: "host", Address: e.Address, Labels: maps.Clone(e.Labels), DesiredState: "ready", Actual: "pending", CreatedAt: e.CreatedAt, UpdatedAt: e.UpdatedAt, Platform: e.Platform, User: e.User, EnrollmentID: e.ID}
	// Only validation records a platform. A machine may have an empty
	// /etc/machine-id, so its identity does not say whether it was validated.
	if e.Platform != "" {
		h.Actual = "verified"
	}
	h.setIdentityProjection(e.PublicKey)
	return h
}

// enrollmentFor accepts an explicit enrollment ID or the saved host's name.
func (s *Service) enrollmentFor(host, id string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	e := s.enrollments[id]
	if id == "" {
		e = s.pendingLocked(host)
	}
	if e == nil || e.HostID != host {
		return ""
	}
	return e.ID
}

// missingLocked explains why no initialized host answers to a reference.
func (s *Service) missingLocked(reference string) error {
	if s.pendingLocked(reference) != nil {
		return ErrNotSetUp
	}
	return fmt.Errorf("host not found")
}
