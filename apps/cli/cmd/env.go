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
	c := apiclient.New(cfg.ServerURL, cfg.APIKey)
	c.OrganizationID = cfg.OrganizationID
	return c, nil
}

var envMembersCmd = &cobra.Command{
	Use:   "members <env-name>",
	Short: "List members of an environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var members []struct {
			MemberID  string `json:"memberId"`
			UserID    string `json:"userId"`
			Email     string `json:"email"`
			Name      string `json:"name"`
			Role      string `json:"role"`
			CreatedAt string `json:"createdAt"`
		}
		if err := client.Query("environment.listMembers", map[string]string{"name": args[0]}, &members); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Member ID", "Name", "Email", "Role"})
		table.SetBorder(false)
		for _, m := range members {
			table.Append([]string{m.MemberID, m.Name, m.Email, m.Role})
		}
		table.Render()
		return nil
	},
}

var envAddMemberCmd = &cobra.Command{
	Use:   "add-member <env-name>",
	Short: "Add a member to an environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		email, _ := cmd.Flags().GetString("email")
		if email == "" {
			return fmt.Errorf("--email is required")
		}
		role, _ := cmd.Flags().GetString("role")

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			MemberID string `json:"memberId"`
			Email    string `json:"email"`
			Role     string `json:"role"`
		}
		if err := client.Mutation("environment.addMember", map[string]string{
			"name":  args[0],
			"email": email,
			"role":  role,
		}, &result); err != nil {
			return err
		}

		fmt.Printf("Added %s to %q as %s\n", result.Email, args[0], result.Role)
		return nil
	},
}

var envRemoveMemberCmd = &cobra.Command{
	Use:   "remove-member <env-name>",
	Short: "Remove a member from an environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		memberID, _ := cmd.Flags().GetString("member-id")
		if memberID == "" {
			return fmt.Errorf("--member-id is required (get it from: devhub env members <name>)")
		}

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Removed string `json:"removed"`
		}
		if err := client.Mutation("environment.removeMember", map[string]string{
			"name":     args[0],
			"memberId": memberID,
		}, &result); err != nil {
			return err
		}

		fmt.Printf("Removed member %s from %q\n", result.Removed, args[0])
		return nil
	},
}

var envUseCmd = &cobra.Command{
	Use:   "use <name>",
	Short: "Set the active environment for app commands",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		cfg, err := config.Load()
		if err != nil {
			return fmt.Errorf("load config: %w", err)
		}
		if cfg == nil || cfg.APIKey == "" {
			return fmt.Errorf("not logged in — run: devhub auth login")
		}

		// Resolve environment name → org ID via the API
		client := apiclient.New(cfg.ServerURL, cfg.APIKey)
		var envs []struct {
			Name  string `json:"name"`
			OrgID string `json:"orgId"`
		}
		if err := client.Query("environment.list", nil, &envs); err != nil {
			return fmt.Errorf("list environments: %w", err)
		}
		var orgID string
		for _, e := range envs {
			if e.Name == args[0] {
				orgID = e.OrgID
				break
			}
		}
		if orgID == "" {
			return fmt.Errorf("environment %q not found", args[0])
		}

		cfg.OrganizationID = orgID
		if err := config.Save(cfg); err != nil {
			return fmt.Errorf("save config: %w", err)
		}
		fmt.Printf("Active environment set to %q\n", args[0])
		return nil
	},
}

func init() {
	envCreateCmd.Flags().String("owner-email", "", "Owner email (required)")
	envAddMemberCmd.Flags().String("email", "", "User email to add (required)")
	envAddMemberCmd.Flags().String("role", "member", "Role: owner, admin, or member")
	envRemoveMemberCmd.Flags().String("member-id", "", "Member ID to remove (required)")
	envCmd.AddCommand(envListCmd, envCreateCmd, envDeleteCmd, envMembersCmd, envAddMemberCmd, envRemoveMemberCmd, envUseCmd)
}
