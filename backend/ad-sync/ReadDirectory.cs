using System;
using System.Collections.Generic;
using System.DirectoryServices.Protocols;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class ReadDirectory
{
    private const string BaseDn = "DC=guston,DC=lk";
    private const string Enabled = "(!(userAccountControl:1.2.840.113556.1.4.803:=2))";

    private static int Main(string[] args)
    {
        try
        {
            var json = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue };
            var mappings = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var mapping in json.Deserialize<Dictionary<string, string>>(File.ReadAllText(args[0])))
            {
                if (!mapping.Key.StartsWith("OU=", StringComparison.OrdinalIgnoreCase) ||
                    !mapping.Key.EndsWith("," + BaseDn, StringComparison.OrdinalIgnoreCase) ||
                    String.IsNullOrWhiteSpace(mapping.Value))
                    throw new InvalidDataException("Invalid department OU mapping.");
                mappings.Add(mapping.Key, mapping.Value.Trim());
            }

            var server = new LdapDirectoryIdentifier("ad.guston.lk", 389, true, false);
            using (var ldap = new LdapConnection(server, CredentialCache.DefaultNetworkCredentials, AuthType.Negotiate))
            {
                ldap.Timeout = TimeSpan.FromSeconds(15);
                ldap.SessionOptions.ProtocolVersion = 3;
                ldap.SessionOptions.Signing = true;
                ldap.SessionOptions.Sealing = true;
                ldap.SessionOptions.ReferralChasing = ReferralChasingOptions.None;
                ldap.Bind();

                var employees = Search(ldap, "(&(objectCategory=person)(objectClass=user)" + Enabled + ")",
                    new[] { "sAMAccountName", "displayName", "mail", "department", "userPrincipalName", "objectGUID" },
                    mappings);
                var computers = Search(ldap, "(&(objectCategory=computer)" + Enabled + ")",
                    new[] { "sAMAccountName", "department" }, mappings);
                Console.OutputEncoding = new UTF8Encoding(false);
                Console.WriteLine(json.Serialize(new { employees, computers }));
            }
            return 0;
        }
        catch (Exception error)
        {
            // LDAP diagnostics can contain directory data. Report only the failure type.
            Console.Error.WriteLine("AD snapshot failed (" + error.GetType().Name + ").");
            return 1;
        }
    }

    private static List<Dictionary<string, string>> Search(LdapConnection ldap, string filter, string[] attributes,
        Dictionary<string, string> mappings)
    {
        var rows = new List<Dictionary<string, string>>();
        var request = new SearchRequest(BaseDn, filter, SearchScope.Subtree, attributes);
        var page = new PageResultRequestControl(500) { IsCritical = true };
        request.Controls.Add(page);

        do
        {
            var response = (SearchResponse)ldap.SendRequest(request);
            foreach (SearchResultEntry entry in response.Entries)
            {
                var row = new Dictionary<string, string>();
                foreach (string attribute in attributes)
                {
                    DirectoryAttribute value = entry.Attributes[attribute];
                    if (attribute == "objectGUID")
                        row["objectGuid"] = new Guid((byte[])value.GetValues(typeof(byte[]))[0]).ToString();
                    else
                        row[attribute] = value == null || value.Count == 0 ? null :
                            (string)value.GetValues(typeof(string))[0];
                }
                if (String.IsNullOrWhiteSpace(row["department"]))
                {
                    string[] rdns = Regex.Matches(entry.DistinguishedName, @"(?:\\.|[^\\,])+")
                        .Cast<Match>().Select(match => match.Value).ToArray();
                    for (int i = 1; i < rdns.Length; i++)
                    {
                        string department;
                        if (rdns[i].StartsWith("OU=", StringComparison.OrdinalIgnoreCase) &&
                            mappings.TryGetValue(String.Join(",", rdns, i, rdns.Length - i), out department))
                        {
                            row["department"] = department;
                            break;
                        }
                    }
                }
                rows.Add(row);
            }
            var result = response.Controls.OfType<PageResultResponseControl>().Single();
            page.Cookie = result.Cookie;
        } while (page.Cookie.Length > 0);

        return rows;
    }
}
