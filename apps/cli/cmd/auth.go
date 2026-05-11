package cmd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"syscall"

	"github.com/spf13/cobra"
	"github.com/srkn0/devhub-cli/internal/config"
	"golang.org/x/term"
)

var authCmd = &cobra.Command{
	Use:   "auth",
	Short: "Authentication commands",
}

var loginCmd = &cobra.Command{
	Use:   "login",
	Short: "Log in and store an API key",
	RunE: func(cmd *cobra.Command, args []string) error {
		serverURL, _ := cmd.Flags().GetString("server")

		fmt.Print("Email: ")
		var email string
		fmt.Scanln(&email)

		fmt.Print("Password: ")
		passwordBytes, err := term.ReadPassword(syscall.Stdin)
		if err != nil {
			return fmt.Errorf("read password: %w", err)
		}
		fmt.Println()

		signInBody, _ := json.Marshal(map[string]string{"email": email, "password": string(passwordBytes)})
		signInResp, err := http.Post(serverURL+"/api/auth/sign-in/email", "application/json", bytes.NewReader(signInBody))
		if err != nil {
			return fmt.Errorf("sign in: %w", err)
		}
		defer signInResp.Body.Close()
		if signInResp.StatusCode != 200 {
			body, _ := io.ReadAll(signInResp.Body)
			return fmt.Errorf("sign in failed (%d): %s", signInResp.StatusCode, string(body))
		}

		var sessionCookie string
		for _, cookie := range signInResp.Cookies() {
			if strings.Contains(cookie.Name, "session_token") {
				sessionCookie = cookie.Name + "=" + cookie.Value
				break
			}
		}
		if sessionCookie == "" {
			return fmt.Errorf("no session cookie returned")
		}

		apiKeyBody, _ := json.Marshal(map[string]string{"name": "devhub-cli"})
		apiKeyReq, _ := http.NewRequest("POST", serverURL+"/api/auth/api-key/create", bytes.NewReader(apiKeyBody))
		apiKeyReq.Header.Set("Content-Type", "application/json")
		apiKeyReq.Header.Set("Cookie", sessionCookie)
		apiKeyReq.Header.Set("Origin", serverURL)

		apiKeyResp, err := http.DefaultClient.Do(apiKeyReq)
		if err != nil {
			return fmt.Errorf("create API key: %w", err)
		}
		defer apiKeyResp.Body.Close()
		if apiKeyResp.StatusCode != 200 {
			body, _ := io.ReadAll(apiKeyResp.Body)
			return fmt.Errorf("API key creation failed (%d): %s", apiKeyResp.StatusCode, string(body))
		}

		var keyResult struct {
			Key string `json:"key"`
		}
		if err := json.NewDecoder(apiKeyResp.Body).Decode(&keyResult); err != nil {
			return fmt.Errorf("parse API key response: %w", err)
		}

		if err := config.Save(&config.Config{ServerURL: serverURL, APIKey: keyResult.Key, UserEmail: email}); err != nil {
			return fmt.Errorf("save config: %w", err)
		}
		fmt.Printf("Logged in as %s\n", email)
		return nil
	},
}

var logoutCmd = &cobra.Command{
	Use:   "logout",
	Short: "Remove stored credentials",
	RunE: func(cmd *cobra.Command, args []string) error {
		if err := config.Delete(); err != nil {
			return fmt.Errorf("delete config: %w", err)
		}
		fmt.Println("Logged out")
		return nil
	},
}

func init() {
	loginCmd.Flags().String("server", "http://localhost:3000", "devhub server URL")
	authCmd.AddCommand(loginCmd, logoutCmd)
}
