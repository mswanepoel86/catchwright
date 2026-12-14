package sub

import "testing"

func TestAdd(t *testing.T) {
	if Add(1, 2) != 3 {
		t.Fatal("bad sum")
	}
}

func Test_addZero(t *testing.T) {}

func testhelper(t *testing.T) {}

func Testlower(t *testing.T) {}

func ExampleAdd() {}

func FuzzAdd(f *testing.F) {}

func BenchmarkAdd(b *testing.B) {}
