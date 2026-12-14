package lib

import "testing"

func TestTwice(t *testing.T) {
	if Twice(2) != 4 {
		t.Errorf("got %d", Twice(2))
	}
}
