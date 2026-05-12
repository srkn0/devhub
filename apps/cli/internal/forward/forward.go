package forward

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"golang.org/x/net/websocket"
)

// StartTunnel opens a local TCP listener on localPort and tunnels each connection
// through the API's WebSocket port-forward proxy at wsURL.
func StartTunnel(ctx context.Context, localPort int, wsURL, apiKey string) error {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", localPort))
	if err != nil {
		return fmt.Errorf("cannot bind port %d: %w", localPort, err)
	}
	defer ln.Close()

	fmt.Printf("Forwarding 127.0.0.1:%d → %s\n", localPort, wsURL)
	fmt.Println("Press Ctrl+C to stop")

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		select {
		case <-sigCh:
		case <-ctx.Done():
		}
		ln.Close()
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-ctx.Done():
				return nil
			default:
				return err
			}
		}
		go tunnel(conn, wsURL, apiKey)
	}
}

func tunnel(local net.Conn, wsURL, apiKey string) {
	defer local.Close()

	cfg, err := websocket.NewConfig(wsURL, "http://localhost")
	if err != nil {
		fmt.Fprintf(os.Stderr, "ws config error: %v\n", err)
		return
	}
	cfg.Header = http.Header{"x-api-key": []string{apiKey}}

	ws, err := websocket.DialConfig(cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ws dial error: %v\n", err)
		return
	}
	defer ws.Close()
	ws.PayloadType = websocket.BinaryFrame

	done := make(chan struct{})
	go func() {
		defer close(done)
		io.Copy(ws, local) //nolint:errcheck
	}()
	io.Copy(local, ws) //nolint:errcheck
	<-done
}
