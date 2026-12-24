package access

// A long-lived request, such as a terminal, asks here whether the session that
// opened it is still signed in.

import "context"

// Session identifies the signed-in session of a request without holding its
// token: ID is a digest, Alive reports whether it is still signed in.
type Session struct {
	ID    string
	Alive func(context.Context) bool
}

type sessionKey struct{}

// WithSession attaches a session to a request's context.
func WithSession(ctx context.Context, session Session) context.Context {
	return context.WithValue(ctx, sessionKey{}, session)
}

// SessionOf returns the session the access middleware attached.
func SessionOf(ctx context.Context) (Session, bool) {
	session, ok := ctx.Value(sessionKey{}).(Session)
	return session, ok
}
