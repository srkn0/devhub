package cmd

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/olekukonko/tablewriter"
	"github.com/spf13/cobra"
	"github.com/srkn0/devhub-cli/internal/config"
	"github.com/srkn0/devhub-cli/internal/forward"
)

var workspaceCmd = &cobra.Command{
	Use:   "workspace",
	Short: "Manage workspaces in the active environment",
}

var workspaceListCmd = &cobra.Command{
	Use:   "list",
	Short: "List workspaces in the active environment",
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var workspaces []struct {
			Name      string   `json:"name"`
			Repos     []string `json:"repos"`
			Phase     string   `json:"phase"`
			Ready     bool     `json:"ready"`
			CreatedAt string   `json:"createdAt"`
		}
		if err := client.Query("workspace.list", nil, &workspaces); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Name", "Repos", "Phase", "Ready", "Created"})
		table.SetBorder(false)
		for _, w := range workspaces {
			ready := "No"
			if w.Ready {
				ready = "Yes"
			}
			table.Append([]string{w.Name, strings.Join(w.Repos, ", "), w.Phase, ready, w.CreatedAt})
		}
		table.Render()
		return nil
	},
}

var workspaceCreateCmd = &cobra.Command{
	Use:   "create <name>",
	Short: "Create a workspace in the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		repos, _ := cmd.Flags().GetStringArray("repo")
		sshKeyPath, _ := cmd.Flags().GetString("ssh-key")

		input := map[string]any{
			"name":  args[0],
			"repos": repos,
		}

		if sshKeyPath != "" {
			data, err := os.ReadFile(sshKeyPath)
			if err != nil {
				return fmt.Errorf("read SSH key: %w", err)
			}
			input["sshKey"] = string(data)
		}

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		if err := client.Mutation("workspace.create", input, &result); err != nil {
			return err
		}

		fmt.Printf("Created workspace %q in namespace %s\n", result.Name, result.Namespace)
		return nil
	},
}

var workspaceDeleteCmd = &cobra.Command{
	Use:   "delete <name>",
	Short: "Delete a workspace from the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Name string `json:"name"`
		}
		if err := client.Mutation("workspace.delete", map[string]string{"name": args[0]}, &result); err != nil {
			return err
		}

		fmt.Printf("Deleted workspace %q\n", args[0])
		return nil
	},
}

var workspaceForwardCmd = &cobra.Command{
	Use:   "forward <name>",
	Short: "Port-forward a workspace to localhost",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		localPort, _ := cmd.Flags().GetInt("local-port")

		cfg, err := config.Load()
		if err != nil {
			return err
		}

		wsBase := strings.Replace(cfg.ServerURL, "https://", "wss://", 1)
		wsBase = strings.Replace(wsBase, "http://", "ws://", 1)

		client, err := loadClient()
		if err != nil {
			return err
		}

		var workspaces []struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		if err := client.Query("workspace.list", nil, &workspaces); err != nil {
			return err
		}

		var namespace string
		for _, w := range workspaces {
			if w.Name == args[0] {
				namespace = w.Namespace
				break
			}
		}
		if namespace == "" {
			return fmt.Errorf("workspace %q not found in active environment", args[0])
		}

		wsURL := fmt.Sprintf("%s/portforward/%s/%s?port=8443", wsBase, namespace, args[0])
		fmt.Printf("Forwarding workspace %q -> localhost:%d\n", args[0], localPort)
		return forward.StartTunnel(context.Background(), localPort, wsURL, cfg.APIKey)
	},
}

func init() {
	workspaceCreateCmd.Flags().StringArray("repo", nil, "Repository URL to clone (repeatable)")
	workspaceCreateCmd.Flags().String("ssh-key", "", "Path to SSH private key file")
	workspaceForwardCmd.Flags().Int("local-port", 8080, "Local port to listen on")

	workspaceCmd.AddCommand(workspaceListCmd)
	workspaceCmd.AddCommand(workspaceCreateCmd)
	workspaceCmd.AddCommand(workspaceDeleteCmd)
	workspaceCmd.AddCommand(workspaceForwardCmd)
}
