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

var appCmd = &cobra.Command{
	Use:   "app",
	Short: "Manage app instances in the active environment",
}

var appListCmd = &cobra.Command{
	Use:   "list",
	Short: "List app instances in the active environment",
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var instances []struct {
			Name        string `json:"name"`
			TemplateRef string `json:"templateRef"`
			Phase       string `json:"phase"`
			Ready       bool   `json:"ready"`
			CreatedAt   string `json:"createdAt"`
		}
		if err := client.Query("appInstance.list", nil, &instances); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Name", "Template", "Phase", "Ready", "Created"})
		table.SetBorder(false)
		for _, i := range instances {
			ready := "No"
			if i.Ready {
				ready = "Yes"
			}
			table.Append([]string{i.Name, i.TemplateRef, i.Phase, ready, i.CreatedAt})
		}
		table.Render()
		return nil
	},
}

var appDeployCmd = &cobra.Command{
	Use:   "deploy <template-name>",
	Short: "Deploy an app from a template into the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		instanceName, _ := cmd.Flags().GetString("name")
		if instanceName == "" {
			return fmt.Errorf("--name is required")
		}
		storage, _ := cmd.Flags().GetString("storage")

		client, err := loadClient()
		if err != nil {
			return err
		}

		input := map[string]any{
			"templateRef": args[0],
			"name":        instanceName,
		}
		if storage != "" {
			input["storage"] = storage
		}

		var result struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		if err := client.Mutation("appInstance.create", input, &result); err != nil {
			return err
		}

		fmt.Printf("Deploying %q from template %q in namespace %s\n", result.Name, args[0], result.Namespace)
		return nil
	},
}

var appDestroyCmd = &cobra.Command{
	Use:   "destroy <name>",
	Short: "Delete an app instance from the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Name string `json:"name"`
		}
		if err := client.Mutation("appInstance.delete", map[string]string{"name": args[0]}, &result); err != nil {
			return err
		}

		fmt.Printf("Deleted %q\n", args[0])
		return nil
	},
}

var appCredentialsCmd = &cobra.Command{
	Use:   "credentials <name>",
	Short: "Print connection credentials for an app instance",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var creds map[string]string
		if err := client.Query("appInstance.getCredentials", map[string]string{"name": args[0]}, &creds); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Key", "Value"})
		table.SetBorder(false)
		for k, v := range creds {
			table.Append([]string{k, v})
		}
		table.Render()
		return nil
	},
}

var appForwardCmd = &cobra.Command{
	Use:   "forward <name>",
	Short: "Port-forward an app instance to localhost",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		localPort, _ := cmd.Flags().GetInt("local-port")
		remotePort, _ := cmd.Flags().GetInt("port")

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
		var instances []struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		if err := client.Query("appInstance.list", nil, &instances); err != nil {
			return err
		}

		var namespace string
		for _, i := range instances {
			if i.Name == args[0] {
				namespace = i.Namespace
				break
			}
		}
		if namespace == "" {
			return fmt.Errorf("instance %q not found in active environment", args[0])
		}

		if localPort == 0 || remotePort == 0 {
			return fmt.Errorf("--local-port and --port are required")
		}

		wsURL := fmt.Sprintf("%s/portforward/%s/%s?port=%d", wsBase, namespace, args[0], remotePort)
		return forward.StartTunnel(context.Background(), localPort, wsURL, cfg.APIKey)
	},
}

func init() {
	appDeployCmd.Flags().StringP("name", "n", "", "Instance name (required)")
	appDeployCmd.Flags().String("storage", "", "Storage size override (e.g. 2Gi)")
	appForwardCmd.Flags().Int("local-port", 0, "Local port to listen on")
	appForwardCmd.Flags().Int("port", 0, "Remote port to forward")

	appCmd.AddCommand(appListCmd)
	appCmd.AddCommand(appDeployCmd)
	appCmd.AddCommand(appDestroyCmd)
	appCmd.AddCommand(appCredentialsCmd)
	appCmd.AddCommand(appForwardCmd)
}
