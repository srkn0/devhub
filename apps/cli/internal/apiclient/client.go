package apiclient

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
)

type Client struct {
	BaseURL        string
	APIKey         string
	OrganizationID string
	http           *http.Client
}

func New(baseURL, apiKey string) *Client {
	return &Client{BaseURL: baseURL, APIKey: apiKey, http: &http.Client{}}
}

func (c *Client) Query(procedure string, input any, result any) error {
	endpoint := fmt.Sprintf("%s/trpc/%s", c.BaseURL, procedure)
	req, err := http.NewRequest("GET", endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("x-api-key", c.APIKey)
	if c.OrganizationID != "" {
		req.Header.Set("x-organization-id", c.OrganizationID)
	}
	if input != nil {
		inputJSON, err := json.Marshal(input)
		if err != nil {
			return err
		}
		q := url.Values{}
		q.Set("input", string(inputJSON))
		req.URL.RawQuery = q.Encode()
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return c.parseResponse(resp, result)
}

func (c *Client) Mutation(procedure string, input any, result any) error {
	endpoint := fmt.Sprintf("%s/trpc/%s", c.BaseURL, procedure)
	body, err := json.Marshal(input)
	if err != nil {
		return err
	}
	req, err := http.NewRequest("POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("x-api-key", c.APIKey)
	if c.OrganizationID != "" {
		req.Header.Set("x-organization-id", c.OrganizationID)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return c.parseResponse(resp, result)
}

type trpcResponse struct {
	Result *struct {
		Data json.RawMessage `json:"data"`
	} `json:"result"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (c *Client) parseResponse(resp *http.Response, result any) error {
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	var envelope trpcResponse
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return fmt.Errorf("invalid response (status %d): %s", resp.StatusCode, string(raw))
	}
	if envelope.Error != nil {
		return fmt.Errorf("API error: %s", envelope.Error.Message)
	}
	if result != nil && envelope.Result != nil {
		return json.Unmarshal(envelope.Result.Data, result)
	}
	return nil
}
