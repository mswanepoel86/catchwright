package api_test

import (
	"testing"

	"example.com/svc/api"
	"github.com/stretchr/testify/require"
)

func TestHandle(t *testing.T) {
	tests := []struct{ in, want string }{{"a", "a"}}
	for _, tc := range tests {
		t.Run(tc.in, func(t *testing.T) { require.Equal(t, tc.want, api.Handle(tc.in)) })
	}
}
