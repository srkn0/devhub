package cmd

import (
	"fmt"
	"os"

	"github.com/olekukonko/tablewriter"
	"github.com/spf13/cobra"
	"github.com/srkn0/devhub-cli/internal/apiclient"
	"github.com/srkn0/devhub-cli/internal/config"
)

var envCmd = &cobra.Command{
	Use:   "env",
	Short: "Manage developer environments (admin only)",
}

var envListCmd = &cobra.Command{
	Use:   "list",
	Short: "List all environments",
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var envs []struct {
			Name          string `json:"name"`
			OwnerEmail    string `json:"ownerEmail"`
			NamespaceName string `json:"namespaceName"`
			Phase         string `json:"phase"`
			CreatedAt     string `json:"createdAt"`
		}
		if err := client.Query("environment.list", nil, &envs); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Name", "Owner", "Namespace", "Phase", "Created"})
		table.SetBorder(false)
		for _, e := range envs {
			table.Append([]string{e.Name, e.OwnerEmail, e.NamespaceName, e.Phase, e.CreatedAt})
		}
		table.Render()
		return nil
	},
}

var envCreateCmd = &cobra.Command{
	Use:   "create <name>",
	Short: "Create a developer environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		ownerEmail, _ := cmd.Flags().GetString("owner-email")
		if ownerEmail == "" {
			return fmt.Errorf("--owner-email is required")
		}

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Name       string `json:"name"`
			OwnerEmail string `json:"ownerEmail"`
		}
		if err := client.Mutation("environment.create", map[string]string{"name": args[0], "ownerEmail": ownerEmail}, &result); err != nil {
			return err
		}

		fmt.Printf("Created environment %q for %s\n", result.Name, result.OwnerEmail)
		return nil
	},
}

var envDeleteCmd = &cobra.Command{
	Use:   "delete <name>",
	Short: "Delete a developer environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Deleted string `json:"deleted"`
		}
		if err := client.Mutation("environment.delete", map[string]string{"name": args[0]}, &result); err != nil {
			return err
		}

		fmt.Printf("Deleted environment %q\n", result.Deleted)
		return nil
	},
}

func loadClient() (*apiclient.Client, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, fmt.Errorf("load config: %w", err)
	}
	if cfg == nil || cfg.APIKey == "" {
		return nil, fmt.Errorf("not logged in — run: devhub auth login")
	}
	return apiclient.New(cfg.ServerURL, cfg.APIKey), nil
}

func init() {
	envCreateCmd.Flags().String("owner-email", "", "Owner email (required)")
	envCmd.AddCommand(envListCmd, envCreateCmd, envDeleteCmd)
}
