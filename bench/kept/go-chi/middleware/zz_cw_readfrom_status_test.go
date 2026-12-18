package middleware

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// cwReadFromObservation is what the handler saw on the wrapped writer, sent
// back to the test over a channel so the test can assert on it after the
// response has crossed the wire.
type cwReadFromObservation struct {
	isReaderFrom    bool
	statusAfterRead int
	bytesAfterRead  int
	readN           int64
	readErr         error
	finalStatus     int
	finalBytes      int
}

// TestCWHttpFancyWriterReadFromStatusOverRealServer drives the httpFancyWriter
// ReadFrom fast path through a real net/http HTTP/1.1 server on loopback and
// checks both what the wrapper reports and what the client receives.
func TestCWHttpFancyWriterReadFromStatusOverRealServer(t *testing.T) {
	cases := []struct {
		name string
		// headerBefore, if non-zero, is passed to WriteHeader before ReadFrom.
		headerBefore int
		readBody     string
		// headerAfter, if non-zero, is passed to WriteHeader after ReadFrom.
		headerAfter int
		writeAfter  string

		wantStatusAfterRead int
		wantBytesAfterRead  int
		wantFinalStatus     int
		wantFinalBytes      int
		wantClientStatus    int
		wantClientBody      string
	}{
		{
			name:                "empty ReadFrom leaves status unset so a later 404 reaches the client",
			readBody:            "",
			headerAfter:         http.StatusNotFound,
			writeAfter:          "missing",
			wantStatusAfterRead: 0,
			wantBytesAfterRead:  0,
			wantFinalStatus:     http.StatusNotFound,
			wantFinalBytes:      7,
			wantClientStatus:    http.StatusNotFound,
			wantClientBody:      "missing",
		},
		{
			name:                "empty ReadFrom then implicit Write records 200",
			readBody:            "",
			writeAfter:          "late",
			wantStatusAfterRead: 0,
			wantBytesAfterRead:  0,
			wantFinalStatus:     http.StatusOK,
			wantFinalBytes:      4,
			wantClientStatus:    http.StatusOK,
			wantClientBody:      "late",
		},
		{
			name:                "non-empty ReadFrom without WriteHeader records 200 and ignores a later 500",
			readBody:            "hello",
			headerAfter:         http.StatusInternalServerError,
			wantStatusAfterRead: http.StatusOK,
			wantBytesAfterRead:  5,
			wantFinalStatus:     http.StatusOK,
			wantFinalBytes:      5,
			wantClientStatus:    http.StatusOK,
			wantClientBody:      "hello",
		},
		{
			name:                "non-empty ReadFrom after explicit 201 keeps 201",
			headerBefore:        http.StatusCreated,
			readBody:            "created",
			wantStatusAfterRead: http.StatusCreated,
			wantBytesAfterRead:  7,
			wantFinalStatus:     http.StatusCreated,
			wantFinalBytes:      7,
			wantClientStatus:    http.StatusCreated,
			wantClientBody:      "created",
		},
		{
			name:                "empty ReadFrom after explicit 202 keeps 202",
			headerBefore:        http.StatusAccepted,
			readBody:            "",
			wantStatusAfterRead: http.StatusAccepted,
			wantBytesAfterRead:  0,
			wantFinalStatus:     http.StatusAccepted,
			wantFinalBytes:      0,
			wantClientStatus:    http.StatusAccepted,
			wantClientBody:      "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			obs := make(chan cwReadFromObservation, 1)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var o cwReadFromObservation
				ww := NewWrapResponseWriter(w, r.ProtoMajor)
				_, o.isReaderFrom = ww.(*httpFancyWriter)
				if tc.headerBefore != 0 {
					ww.WriteHeader(tc.headerBefore)
				}
				// Hide any WriterTo on the source so the fast path is the
				// one under test, as with an *os.File or network body.
				o.readN, o.readErr = ww.(io.ReaderFrom).ReadFrom(struct{ io.Reader }{strings.NewReader(tc.readBody)})
				o.statusAfterRead = ww.Status()
				o.bytesAfterRead = ww.BytesWritten()
				if tc.headerAfter != 0 {
					ww.WriteHeader(tc.headerAfter)
				}
				if tc.writeAfter != "" {
					if _, err := ww.Write([]byte(tc.writeAfter)); err != nil {
						t.Errorf("Write: %v", err)
					}
				}
				o.finalStatus = ww.Status()
				o.finalBytes = ww.BytesWritten()
				obs <- o
			}))
			defer srv.Close()

			resp, err := srv.Client().Get(srv.URL)
			if err != nil {
				t.Fatalf("GET: %v", err)
			}
			defer resp.Body.Close()
			body, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatalf("reading body: %v", err)
			}
			o := <-obs

			if !o.isReaderFrom {
				t.Fatalf("expected NewWrapResponseWriter to return *httpFancyWriter for an HTTP/1.1 server writer")
			}
			if o.readErr != nil {
				t.Errorf("ReadFrom error = %v, want nil", o.readErr)
			}
			if o.readN != int64(len(tc.readBody)) {
				t.Errorf("ReadFrom n = %d, want %d", o.readN, len(tc.readBody))
			}
			if o.statusAfterRead != tc.wantStatusAfterRead {
				t.Errorf("Status() after ReadFrom = %d, want %d", o.statusAfterRead, tc.wantStatusAfterRead)
			}
			if o.bytesAfterRead != tc.wantBytesAfterRead {
				t.Errorf("BytesWritten() after ReadFrom = %d, want %d", o.bytesAfterRead, tc.wantBytesAfterRead)
			}
			if o.finalStatus != tc.wantFinalStatus {
				t.Errorf("final Status() = %d, want %d", o.finalStatus, tc.wantFinalStatus)
			}
			if o.finalBytes != tc.wantFinalBytes {
				t.Errorf("final BytesWritten() = %d, want %d", o.finalBytes, tc.wantFinalBytes)
			}
			if resp.StatusCode != tc.wantClientStatus {
				t.Errorf("client status = %d, want %d", resp.StatusCode, tc.wantClientStatus)
			}
			if string(body) != tc.wantClientBody {
				t.Errorf("client body = %q, want %q", body, tc.wantClientBody)
			}
		})
	}
}
